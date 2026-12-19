import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { auth, callback, checkHeaders, hosted, refusal, renderCloud } from "@/test/cloud";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});
const path = "/i/inst_fixture/secrets";
const url = hosted + "/provider-secrets";
const ref = url + "/ai/token";
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function click(text: string) {
  const el = await screen.findByText(text);
  await waitFor(() => expect(el).toBeEnabled());
  fireEvent.click(el);
}
it("keeps values write-only through creation, cancellation, rotation, soft deletion and restore", async () => {
  const calls: unknown[] = [];
  let status = "";
  const { requests, cache, container } = renderCloud(path, [
    http.get(url, ({ request }) => {
      const pending = new URL(request.url).searchParams.get("include_pending_deletion") === "true";
      const secret = {
        realm: "ai",
        name: "token",
        ref: "ai/token",
        provider_secret_id: "s",
        current_epoch: "epoch-1",
        status,
        description: "Example",
        updated_at: "today",
        scheduled_deletion_at: status === "pending_deletion" ? "tomorrow" : null,
      };
      return HttpResponse.json({ provider_secrets: status === "active" || pending ? [secret] : [] });
    }),
    http.post(url, async ({ request }) => {
      calls.push(await request.json());
      status = "active";
      return HttpResponse.json({});
    }),
    http.put(ref, async ({ request }) => {
      calls.push(await request.json());
      return HttpResponse.json({});
    }),
    http.delete(ref, ({ request }) => {
      calls.push(request.url);
      status = "pending_deletion";
      return HttpResponse.json({});
    }),
    http.post(ref + "/restore", () => {
      calls.push("restore");
      status = "active";
      return HttpResponse.json({});
    }),
  ]);
  function enter(value: string) {
    const field = screen.getByLabelText("Secret value");
    expect(field).toHaveAttribute("type", "password");
    expect(field).toHaveAttribute("autocomplete", "new-password");
    expect(field).toHaveValue("");
    change("Secret value", value);
    expect(container.innerHTML).not.toContain(value);
  }
  await click("Create secret");
  enter("private-cancel");
  await click("Cancel");
  await click("Create secret");
  change("Realm", "ai");
  change("Name", "token");
  change("Description", "Example");
  enter("private-a");
  await click("Confirm create");
  expect(screen.queryByLabelText("Secret value")).toBeNull();
  await click("Rotate");
  enter("private-b");
  await click("Confirm rotate");
  expect(screen.queryByLabelText("Secret value")).toBeNull();
  await click("Delete");
  change("Recovery window (days)", "12");
  await click("Confirm delete");
  await screen.findByText("Secret scheduled for deletion.");
  fireEvent.click(screen.getByLabelText("Show pending deletion"));
  await screen.findByText(/Scheduled deletion: tomorrow/);
  await click("Restore");
  await click("Confirm restore");
  await screen.findByText("Secret saved.");
  expect(calls).toEqual([
    { realm: "ai", name: "token", description: "Example", secret_value: "private-a" },
    { expected_epoch: "epoch-1", secret_value: "private-b" },
    ref + "?recovery_window_days=12",
    "restore",
  ]);
  expect(container.innerHTML).not.toContain("private-");
  expect(
    JSON.stringify(
      cache
        .getQueryCache()
        .getAll()
        .map((q) => q.state),
    ),
  ).not.toContain("private-");
  checkHeaders(requests);
});
it.each(["member", "owner"])("hides all forms on role or server refusal (%s)", async (role) => {
  const { requests } = renderCloud(path, [
    http.post(auth + "/callback/github", () =>
      HttpResponse.json({ ...callback, principal: { ...callback.principal, org_role: role } }),
    ),
    http.get(url, () => refusal("forbidden")),
  ]);
  await screen.findByText(/Only organization owners/);
  expect(screen.queryByText("Create secret")).toBeNull();
  expect(document.querySelector("main form")).toBeNull();
  expect(requests.some((r) => r.url === url)).toBe(role === "owner");
});
it("lands on the first ready hosted world and switches by ID", async () => {
  const { router } = renderCloud("/");
  await screen.findByText("user@example.org");
  expect(screen.getByText("org1")).toBeVisible();
  expect(router.state.location.pathname).toBe("/i/inst_fixture");
  change("Hosted world", "second");
  await waitFor(() => expect(router.state.location.pathname).toBe("/i/second"));
});
it("discards the submitted secret even when the service rejects it", async () => {
  const { container } = renderCloud(path, [
    http.get(url, () => HttpResponse.json({ provider_secrets: [] })),
    http.post(url, () => refusal("invalid", 400, "private-input")),
  ]);
  await click("Create secret");
  change("Realm", "ai");
  change("Name", "token");
  change("Secret value", "private-input");
  await click("Confirm create");
  await screen.findByText(/Could not save/);
  expect(container.innerHTML).not.toContain("private-input");
  await click("Create secret");
  expect(screen.getByLabelText("Secret value")).toHaveValue("");
});

it.each([
  [409, "A secret with this name already exists."],
  [400, "Invalid realm name."],
] as const)("omits blank descriptions and shows the API diagnostic for HTTP %s", async (status, message) => {
  let body: unknown;
  const { container } = renderCloud(path, [
    http.get(url, () => HttpResponse.json({ provider_secrets: [] })),
    http.post(url, async ({ request }) => {
      body = await request.json();
      return refusal("invalid", status, message);
    }),
  ]);
  await click("Create secret");
  change("Realm", "ai");
  change("Name", "token");
  change("Description", "   ");
  change("Secret value", "private-input");
  await click("Confirm create");
  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(body).toEqual({ realm: "ai", name: "token", secret_value: "private-input" });
  expect(container.innerHTML).not.toContain("private-input");
});
it("shows service availability errors when loading secrets", async () => {
  renderCloud(path, [http.get(url, () => refusal("unavailable", 503, "Secret store unavailable."))]);
  expect(await screen.findByRole("alert")).toHaveTextContent("Secret store unavailable.");
});
