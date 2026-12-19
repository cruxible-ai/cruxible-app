import { StrictMode } from "react";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { http, HttpResponse, type RequestHandler } from "msw";
import { vi, expect, type Mock } from "vitest";
import { CloudAuthProvider } from "@/cloud/CloudAuthContext";
import { DataSourceProvider } from "@/api/DataSourceContext";
import { SettingsProvider } from "@/lib/settings";
import { createRoutes } from "@/app/router";
import { AUTHORED, buildHandlers } from "@/fixtures/handlers";
import { server } from "./msw-server";

export const base = "https://cloud.example";
export const control = base + "/api/v1/control-plane";
export const runtime = base + "/api/v1/inst_fixture";
export const org = control + "/orgs/org1/instances";
export const hosted = org + "/inst_fixture";
export const auth = control + "/auth";
export const pendingKey = "cruxible.cloud.oauth_pending";
export const redirectUri = location.origin + "/auth/callback/github";
export const session = {
  session_id: "session",
  user_id: "user1",
  org_id: "org1",
  provider: "github",
  revoked_at: null,
};
export const token = "test-session-header";
export const callback = {
  session,
  session_token: token,
  principal: { user_id: "user1", email: "user@example.org", org_id: "org1", org_role: "owner" },
};
export const refusal = (error_code: string, status = 403, message = "Refused") =>
  HttpResponse.json({ error_code, message }, { status });

export function renderCloud(path: string, handlers: RequestHandler[] = [], signedIn = true) {
  const requests: Request[] = [];
  server.use(
    http.all(base + "/*", ({ request }) => {
      requests.push(request);
    }),
    ...handlers,
    http.get(auth + "/session", () => refusal("unauthorized", 401)),
    http.post(auth + "/callback/github", () => HttpResponse.json(callback)),
    http.post(auth + "/login/:provider", () =>
      HttpResponse.json({ state: "oauth-state", authorization_url: "https://identity.example/login" }),
    ),
    http.get(org, () =>
      HttpResponse.json({
        instances: [
          { instance_id: "inst_fixture", status: "ready" },
          { instance_id: "second", status: "ready" },
        ],
      }),
    ),
    ...buildHandlers(base, AUTHORED),
  );
  if (signedIn)
    sessionStorage.setItem(
      pendingKey,
      JSON.stringify({ provider: "github", state: "oauth-state", redirectUri, returnTo: path }),
    );
  const router = createMemoryRouter(createRoutes(true), {
    initialEntries: [signedIn ? "/auth/callback/github?code=abc&state=oauth-state" : path],
  });
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60000 } } });
  const redirect: Mock = vi.fn();
  const { container } = render(
    <StrictMode>
      <QueryClientProvider client={cache}>
        <CloudAuthProvider config={{ apiBaseUrl: "", cloudControlPlaneUrl: base }} redirect={redirect}>
          <DataSourceProvider>
            <SettingsProvider>
              <RouterProvider router={router} />
            </SettingsProvider>
          </DataSourceProvider>
        </CloudAuthProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
  return { container, router, cache, redirect, requests };
}
export function checkHeaders(requests: Request[]) {
  expect(requests.length).toBeGreaterThan(0);
  for (const req of requests) {
    expect(req.credentials, req.url).toBe("include");
    expect(req.headers.get("Authorization")).toBeNull();
    const authenticated = req.method !== "GET" && !/\/auth\/(login|callback)\//.test(req.url);
    expect(req.headers.get("X-Cruxible-Session"), req.url).toBe(authenticated ? token : null);
    expect(req.url).not.toContain(token);
  }
}
