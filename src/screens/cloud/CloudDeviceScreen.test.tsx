import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { auth, checkHeaders, refusal, renderCloud, session } from "@/test/cloud";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});
const path = "/device?user_code=abcdefghjk";
it.each([true, false])("preserves device code through login (cookie=%s)", async (cookie) => {
  const { router } = renderCloud(
    path,
    cookie ? [http.get(auth + "/session", () => HttpResponse.json({ session }))] : [],
    false,
  );
  await screen.findByText("Continue with Google");
  expect(router.state.location.pathname).toBe("/login");
  expect(new URLSearchParams(router.state.location.search).get("next")).toBe(path);
});
it.each(["Approve", "Deny"])("requires an explicit %s decision", async (action) => {
  const bodies: unknown[] = [];
  const status = action === "Approve" ? "approved" : "denied";
  const { requests } = renderCloud(path, [
    http.post(auth + "/device/authorize", async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ user_code: "ABCDE-FGHJK", status });
    }),
  ]);
  expect(await screen.findByText("ABCDE-FGHJK")).toBeVisible();
  expect(screen.getByText(/user@example.org.*org1/)).toBeVisible();
  expect(bodies).toEqual([]);
  fireEvent.click(screen.getByText(action));
  await screen.findByText("Device ABCDE-FGHJK " + status + ".");
  expect(bodies).toEqual([{ user_code: "ABCDE-FGHJK", decision: action.toLowerCase() }]);
  checkHeaders(requests);
});
it.each([
  ["device_user_code_invalid", 400, /Invalid device code/],
  ["expired_token", 400, /expired/],
  ["device_approval_rate_limited", 429, /Too many attempts/],
] as const)("explains %s", async (code, status, message) => {
  renderCloud(path, [http.post(auth + "/device/authorize", () => refusal(code, status))]);
  fireEvent.click(await screen.findByText("Approve"));
  expect(await screen.findByText(message)).toBeVisible();
});
