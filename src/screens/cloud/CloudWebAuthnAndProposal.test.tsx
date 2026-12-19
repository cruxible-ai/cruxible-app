import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { checkHeaders, hosted, refusal, renderCloud, runtime } from "@/test/cloud";
import { mockPasskey, principal, statement } from "@/test/passkey";
import { BELIEFS } from "@/fixtures/authored/proposal-diff";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});
const credentials = runtime + "/runtime/credentials";
const bindings = hosted + "/principal-bindings";
const path = "/i/inst_fixture/passkey";
const deep = "/orgs/org1/instances/inst_fixture/proposals/" + BELIEFS;
const route = runtime + "/proposals/:proposal";
const digest = "sha256:" + "c".repeat(64);
const terms = { principal_id: "reviewer", label: "Work", permission_mode: "graph_write" };
function identity(bound = () => true) {
  return [
    http.get(runtime + "/whoami", () => HttpResponse.json({ actor_id: bound() ? "reviewer" : null })),
    http.get(credentials, () =>
      HttpResponse.json({ credentials: bound() ? [{ credential_id: "cred", ...terms }] : [] }),
    ),
    http.get(bindings, () =>
      HttpResponse.json({
        principal_bindings: bound() ? [{ runtime_credential_id: "cred", binding_id: "bind" }] : [],
      }),
    ),
    http.get(runtime + "/orient", ({ request }) => {
      if (new URL(request.url).searchParams.get("section") === "principals")
        return HttpResponse.json({ principals: [principal] });
    }),
  ];
}
function proposalCard(status: string, actor: string, wait?: Promise<void>) {
  return http.post(runtime + "/get-batch", async ({ request }) => {
    const { refs } = (await request.clone().json()) as { refs: string[] };
    if (refs[0] !== BELIEFS) return;
    await wait;
    return HttpResponse.json({
      results: [{ kind: "proposal", card: { proposal: BELIEFS, status, actor } }],
    });
  });
}
async function click(label: string) {
  const el = await screen.findByRole("button", { name: label });
  await waitFor(() => expect(el).toBeEnabled());
  fireEvent.click(el);
}
it("enrolls and proposes a public principal, then links to the admission", async () => {
  const { create } = await mockPasskey();
  let body: unknown;
  const { requests } = renderCloud(path, [
    ...identity(),
    http.post(runtime + "/principals/proposals", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ proposal: { admission: { proposal_id: "new" } } });
    }),
  ]);
  const principalId = await screen.findByLabelText("Principal ID");
  fireEvent.change(principalId, { target: { value: "Reviewer" } });
  expect(principalId).toBeInvalid();
  fireEvent.change(principalId, { target: { value: "reviewer-1.test_id" } });
  expect(principalId).toBeValid();
  fireEvent.change(principalId, { target: { value: "reviewer" } });
  fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Reviewer" } });
  await click("Enroll passkey");
  await click("Propose principal registration");
  expect(await screen.findByText("View registration proposal")).toHaveAttribute(
    "href",
    "/i/inst_fixture/p/new",
  );
  expect(create).toHaveBeenCalledOnce();
  expect(body).toEqual({
    principal: { ...principal, public_key: expect.stringMatching(/^04[0-9a-f]{128}$/) },
    proposal_name: "add-reviewer",
  });
  checkHeaders(requests);
});
it("binds, rotates with one ceremony across both steps and revokes the caller's binding", async () => {
  let bound = false;
  const { get } = await mockPasskey();
  const bodies: unknown[] = [];
  const { requests } = renderCloud(path, [
    ...identity(() => bound),
    http.post(credentials, async ({ request }) => {
      bodies.push(await request.json());
      bound = true;
      return HttpResponse.json({ status: "minted" });
    }),
    http.post(credentials + "/cred/rotate", async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({
        status: bodies.length === 2 ? "would_rotate" : "rotated",
        coordinate: { digest: "coordinate" },
      });
    }),
    http.post(bindings + "/bind/revoke", () => {
      bound = false;
      return HttpResponse.json({ principal_binding: {} });
    }),
  ]);
  fireEvent.change(await screen.findByLabelText("Label"), { target: { value: "Work" } });
  await click("Sign & bind with passkey");
  await screen.findByText("Principal bound.");
  expect(bodies[0]).toMatchObject({
    ...terms,
    principal_proof: {
      tag: "cruxible-runtime-credential-proof-v2",
      statement: { ...terms, instance_id: "inst_fixture" },
    },
  });
  await click("Rotate binding");
  await screen.findByText("Binding rotated.");
  expect(bodies[1]).toEqual({ principal_proof: expect.objectContaining({ signature: "MAYCAQECAQI" }) });
  expect(bodies[2]).toEqual({ ...(bodies[1] as object), dry_run: false, at: "coordinate" });
  expect(get).toHaveBeenCalledTimes(2);
  await click("Revoke binding");
  await screen.findByText("Binding revoked.");
  expect(bound).toBe(false);
  checkHeaders(requests);
});
it("signs the reviewed deep link once, holds and activates the approval", async () => {
  const { get } = await mockPasskey();
  const bodies: unknown[] = [];
  const { requests } = renderCloud(deep, [
    ...identity(),
    http.post(route + "/approval-challenge", async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({
        proposal_id: BELIEFS,
        statement,
        signer_principal: principal,
        review: { candidate_digest: digest },
      });
    }),
    http.post(route + "/approvals", async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ signer_id: "reviewer", not_activated: "held" });
    }),
    http.post(route + "/activate", async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ status: "accepted" });
    }),
  ]);
  fireEvent.click(await screen.findByLabelText("Hold activation"));
  await click("Approve with passkey");
  await click("Activate");
  const receipt = within(await screen.findByText(/^Accepted ·/));
  expect(receipt.getByText("State graph")).toHaveAttribute("href", "/i/inst_fixture/graph");
  expect(receipt.getByText("View Ledger")).toHaveAttribute("href", "/i/inst_fixture/ledger");
  expect(get).toHaveBeenCalledOnce();
  expect(bodies).toEqual([
    { signer_id: "reviewer", reviewed_candidate_digest: digest },
    {
      attestation: {
        ...statement,
        tag: "cruxible-attest-v2",
        algorithm: "webauthn-es256-v1",
        signature: "MAYCAQECAQI",
        webauthn: { credential_id: "AQID", authenticator_data: "BAU", client_data_json: "Bgc" },
      },
      hold: true,
      reviewed_candidate_digest: digest,
    },
    {},
  ]);
  await waitFor(() => expect(requests.filter((r) => r.url.endsWith("/review")).length).toBeGreaterThan(1));
  checkHeaders(requests);
});
it("distinguishes author, unbound and already-rejected responses without a passkey", async () => {
  const { get } = await mockPasskey();
  const bodies: unknown[] = [];
  const { requests } = renderCloud(deep, [
    ...identity(),
    http.post(route + "/reject", async ({ request }) => {
      bodies.push(await request.json());
      if (bodies.length === 1) return refusal("hosted_principal_binding_required");
      if (bodies.length === 2) return refusal("admission", 409, "Authors must withdraw");
      return HttpResponse.json({ already_rejected: true });
    }),
  ]);
  expect(await screen.findByText("Reject proposal")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Rejection reason"), { target: { value: " Duplicate " } });
  fireEvent.change(screen.getByLabelText(/Reason code/), { target: { value: "duplicate" } });
  for (const msg of [/Bind your Cloud principal/, /Authors must withdraw/, /Proposal already rejected/]) {
    await click("Reject proposal");
    await screen.findByText(msg);
  }
  expect(bodies).toEqual(Array(3).fill({ reason: "Duplicate", reason_code: "duplicate" }));
  expect(get).not.toHaveBeenCalled();
  checkHeaders(requests);
});
it("offers binding when unbound", async () => {
  renderCloud(
    deep,
    identity(() => false),
  );
  expect(await screen.findByText("Manage passkey binding")).toHaveAttribute("href", path);
  expect(screen.queryByText("Reject proposal")).toBeNull();
});
it("stops mismatched organizations before opening a runtime", async () => {
  const { requests } = renderCloud(deep.replace("org1", "other"));
  await screen.findByText("Organization mismatch");
  expect(requests.some((r) => r.url.startsWith(runtime))).toBe(false);
});
it("refuses a changed candidate before requesting a signature", async () => {
  const { get } = await mockPasskey();
  renderCloud(deep, [
    ...identity(),
    http.post(route + "/approval-challenge", () =>
      HttpResponse.json({
        proposal_id: BELIEFS,
        statement,
        signer_principal: principal,
        review: { candidate_digest: "changed" },
      }),
    ),
  ]);
  await click("Approve with passkey");
  await screen.findByText(/signing challenge changed/);
  expect(get).not.toHaveBeenCalled();
});

it("keeps approval available for author co-signing and directs authors to withdraw", async () => {
  await mockPasskey();
  renderCloud(deep, [...identity(), proposalCard("awaiting_readmit", "reviewer")]);
  await screen.findByText(/Authors cannot reject.*Withdraw via the CLI or MCP/);
  expect(screen.getByText(/independent signer/)).toBeVisible();
  expect(screen.queryByText("Reject proposal")).toBeNull();
  expect(screen.queryByLabelText("Rejection reason")).toBeNull();
  await waitFor(() => expect(screen.getByText("Approve with passkey")).toBeEnabled());
});
it.each(["settled", "incomplete"])("hides decisions while loading and once %s", async (status) => {
  await mockPasskey();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  renderCloud(deep, [...identity(), proposalCard(status, "proposal-author", pending)]);
  function expectNoDecisions() {
    expect(screen.queryByText("Approve with passkey")).toBeNull();
    expect(screen.queryByText("Reject proposal")).toBeNull();
    expect(screen.queryByLabelText("Rejection reason")).toBeNull();
  }
  await screen.findByText(/Passkey ready/);
  expectNoDecisions();
  release();
  await screen.findByText("proposal-author");
  expectNoDecisions();
});
it("refuses a non-WebAuthn signer even with a local passkey binding", async () => {
  const { get } = await mockPasskey();
  renderCloud(deep, [
    ...identity(),
    http.post(route + "/approval-challenge", () =>
      HttpResponse.json({
        proposal_id: BELIEFS,
        statement,
        signer_principal: { principal_id: "reviewer", algorithm: "ed25519" },
        review: { candidate_digest: digest },
      }),
    ),
  ]);
  await click("Approve with passkey");
  await screen.findByText(/requires a WebAuthn ES256 passkey principal/);
  expect(get).not.toHaveBeenCalled();
});
