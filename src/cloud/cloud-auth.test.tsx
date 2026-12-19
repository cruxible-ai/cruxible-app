import { afterEach, it, expect, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import {
  auth,
  base,
  callback,
  checkHeaders,
  org,
  pendingKey,
  redirectUri,
  refusal,
  renderCloud,
  runtime,
  session,
  token,
} from "@/test/cloud";
import { createApiClient } from "@/api/data-source";
import { server } from "@/test/msw-server";
import { isCloudMode, loadConfig } from "@/config";
import { CloudAuthProvider, consumeLogin, sanitizeReturnPath, useCloudAuth } from "./CloudAuthContext";
import { createCloudClient, CloudSessionHeaderMissingError } from "./client";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
  delete window.__CRUXIBLE_CONFIG__;
});
it("only returns safe relative paths", () => {
  for (const path of [
    "//outside",
    "https://outside",
    "/\\outside",
    "/%2foutside",
    "/auth/callback/google",
    "/x/../auth/callback/github",
  ])
    expect(sanitizeReturnPath(path)).toBe("/");
  expect(sanitizeReturnPath("/device?user_code=abc")).toBe("/device?user_code=abc");
});
it("isolates local mode and normalizes injected Cloud config", () => {
  window.__CRUXIBLE_CONFIG__ = { cloudControlPlaneUrl: "  " + base + "/// " };
  expect(loadConfig().cloudControlPlaneUrl).toBe(base);
  window.__CRUXIBLE_CONFIG__ = { cloudControlPlaneUrl: "   " };
  const config = loadConfig();
  expect(isCloudMode(config)).toBe(false);
  const fetch = vi.spyOn(globalThis, "fetch");
  function Probe() {
    return <p>{String(useCloudAuth().enabled)}</p>;
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CloudAuthProvider config={config}>
        <Probe />
      </CloudAuthProvider>
    </QueryClientProvider>,
  );
  expect(screen.getByText("false")).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
});
it("discards corrupted pending login data and tolerates blocked storage", () => {
  sessionStorage.setItem(pendingKey, "{");
  expect(consumeLogin()).toBeNull();
  expect(sessionStorage.getItem(pendingKey)).toBeNull();
  sessionStorage.setItem(pendingKey, JSON.stringify({ provider: "github", returnTo: {} }));
  expect(consumeLogin()).toBeNull();
  vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => {
    throw new DOMException("Blocked", "SecurityError");
  });
  expect(consumeLogin()).toBeNull();
});
it.each(["javascript:void(0)", "data:text/plain,login", "/relative"])(
  "refuses a sign-in URL outside HTTP(S) (%s)",
  async (authorization_url) => {
    const { redirect } = renderCloud(
      "/login",
      [http.post(auth + "/login/github", () => HttpResponse.json({ state: "state", authorization_url }))],
      false,
    );
    fireEvent.click(await screen.findByText("Continue with GitHub"));
    await screen.findByText(/Could not start sign-in/);
    expect(redirect).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(pendingKey)).toBeNull();
  },
);
it("round trips an invite once, retries denied signup, authenticates runtime POST reads and logs out", async () => {
  const bodies: unknown[] = [];
  const start: unknown[] = [];
  const { requests, router, redirect } = renderCloud(
    "/login?next=%2Fi%2Finst_fixture%2Foverview",
    [
      http.post(auth + "/login/github", async ({ request }) => {
        start.push(await request.json());
        return HttpResponse.json({
          state: "oauth-state",
          authorization_url: "https://identity.example/login",
        });
      }),
      http.post(auth + "/callback/github", async ({ request }) => {
        bodies.push(await request.json());
        return bodies.length === 1 ? refusal("human_signup_not_allowed") : HttpResponse.json(callback);
      }),
      http.post(auth + "/logout", () => HttpResponse.json({ session })),
    ],
    false,
  );
  for (const n of [1, 2]) {
    if (n === 2) {
      expect(await screen.findByText(/requires an invitation/)).toBeVisible();
      expect(sessionStorage.getItem(pendingKey)).toBeNull();
      expect(window.location.href).toBe(redirectUri);
      fireEvent.change(screen.getByLabelText(/Invite code/), { target: { value: "inv_private" } });
    }
    fireEvent.click(await screen.findByText("Continue with GitHub"));
    await waitFor(() => expect(redirect).toHaveBeenCalledTimes(n));
    expect(redirect).toHaveBeenCalledWith("https://identity.example/login");
    expect(start[n - 1]).toEqual({ redirect_uri: redirectUri });
    expect(JSON.parse(sessionStorage.getItem(pendingKey)!)).toEqual({
      provider: "github",
      redirectUri,
      state: "oauth-state",
      returnTo: "/i/inst_fixture/overview",
      ...(n === 2 && { inviteCode: "inv_private" }),
    });
    // A fresh browser round trip remounts the callback route.
    if (n === 2) await act(() => router.navigate("/login"));
    const callbackPath = "/auth/callback/github?code=code" + n + "&state=oauth-state";
    window.history.replaceState(null, "", callbackPath);
    await act(() => router.navigate(callbackPath));
  }
  const logout = await screen.findByText("Sign out");
  expect(bodies).toEqual(
    ["code1", "code2"].map((code, i) => ({
      code,
      state: "oauth-state",
      redirect_uri: redirectUri,
      response_mode: "json",
      ...(i === 1 && { invite_code: "inv_private" }),
    })),
  );
  expect(sessionStorage.getItem(pendingKey)).toBeNull();
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/inv_private|test-session-header/);
  await waitFor(() => expect(requests.some((r) => r.url.endsWith("/next"))).toBe(true));
  fireEvent.click(logout);
  await screen.findByText("Continue with GitHub");
  expect(requests.some((r) => r.url.endsWith("/logout"))).toBe(true);
  checkHeaders(requests);
});
it("restores the current route from cookie-only mode and refuses headerless mutations", async () => {
  const path = "/i/inst_fixture/overview?at=123";
  const { redirect, requests } = renderCloud(
    path,
    [http.get(auth + "/session", () => HttpResponse.json({ session, principal: { role: "admin" } }))],
    false,
  );
  const restore = await screen.findByText("Sign in to restore write session");
  await expect(createCloudClient(base, () => null).logout()).rejects.toBeInstanceOf(
    CloudSessionHeaderMissingError,
  );
  expect(requests.every((r) => r.method === "GET")).toBe(true);
  expect(requests.some((r) => r.url === org)).toBe(false);
  expect(screen.queryByLabelText("Instance ID")).toBeNull();
  expect(screen.getByText(session.user_id)).toBeVisible();
  expect(screen.getByText(session.org_id)).toBeVisible();
  expect(screen.getByText("Sign in with another account")).toHaveAttribute(
    "href",
    "/login?next=" + encodeURIComponent(path),
  );
  fireEvent.click(restore);
  await waitFor(() => expect(redirect).toHaveBeenCalled());
  expect(JSON.parse(sessionStorage.getItem(pendingKey)!)).toMatchObject({ returnTo: path });
});
it("ignores a mismatched state and clears pending OAuth data", async () => {
  sessionStorage.setItem(pendingKey, JSON.stringify({ provider: "github", state: "right", redirectUri, returnTo: "/" }));
  const { requests } = renderCloud("/auth/callback/github?state=wrong&code=abc", [], false);
  await screen.findByText(/Sign-in failed/);
  expect(sessionStorage.getItem(pendingKey)).toBeNull();
  expect(requests.some((r) => r.method === "POST")).toBe(false);
});
it("preserves the error envelope and only expires runtime sessions on auth refusals", async () => {
  const rejected = vi.fn();
  const client = createApiClient({
    baseUrl: base,
    credentials: "include",
    getCloudSessionToken: () => token,
    onCloudSessionRejected: rejected,
  });
  const codes = ["forbidden", "human_session_header_required", "expired"];
  server.use(
    http.post(runtime + "/get", () => {
      const code = codes.shift()!;
      return refusal(code, code === "expired" ? 401 : 403);
    }),
  );
  for (const code of [...codes]) {
    const result = await client.POST("/api/v1/{instance_id}/get", {
      params: { path: { instance_id: "inst_fixture" } },
      body: { ref: "x/y" },
    });
    expect(result.error).toMatchObject({ error_code: code });
  }
  expect(rejected.mock.calls).toEqual([["human_session_header_required"], ["expired"]]);
});
it("uses manual entry for a member when listing worlds is denied", async () => {
  const { router } = renderCloud("/", [http.get(org, () => refusal("forbidden"))]);
  fireEvent.change(await screen.findByLabelText("Instance ID"), { target: { value: "inst_fixture" } });
  fireEvent.click(screen.getByText("Open"));
  await waitFor(() => expect(router.state.location.pathname).toBe("/i/inst_fixture"));
  expect(await screen.findByText("Passkey")).toBeVisible();
});
it.each([401, 403])(
  "leaves the active workspace when runtime POST authentication fails (%s)",
  async (status) => {
    const path = "/i/inst_fixture/overview?view=all";
    const { router } = renderCloud(path, [
      http.post(runtime + "/next", () =>
        refusal(status === 401 ? "expired" : "human_session_header_required", status),
      ),
    ]);
    if (status === 401) {
      await screen.findByText("Continue with GitHub");
      expect(new URLSearchParams(router.state.location.search).get("next")).toBe(path);
    } else {
      await screen.findByText("Sign in to restore write session");
      expect(screen.getByText(callback.principal.email)).toBeVisible();
    }
    expect(screen.queryByText("Sign out")).toBeNull();
  },
);
