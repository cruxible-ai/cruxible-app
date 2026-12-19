import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { ApiError } from "@/api/data-source";
import type { ApprovalResult } from "@/cloud/client";
import { useBinding } from "@/cloud/hooks";
import { signApprovalStatementWebAuthn } from "@/cloud/webauthn";
import { Panel } from "@/components/Panel";
import { Alert, button, input, primary, stack } from "./ui";

function failure(error: Error) {
  if (error instanceof ApiError) {
    if (error.errorCode === "hosted_principal_binding_required")
      return "Bind your Cloud principal before deciding this proposal.";
    if (error.errorCode === "already_rejected") return "This proposal was already rejected.";
    if (/withdraw/i.test(error.message))
      return "Authors must withdraw their own proposals instead of rejecting them.";
  }
  return error.message;
}

export function CloudProposalActions({
  id,
  digest,
  status,
  author,
}: {
  id: string;
  digest: string | undefined;
  status: string | undefined;
  author: string | null;
}) {
  const { instance, world, refresh, current, key, loading, error } = useBinding();
  const signer_id = current?.principal_id;
  const canDecide = status === "open" || status === "awaiting_readmit";
  const isAuthor = author && signer_id && author === signer_id;
  const ready =
    key && key.origin === window.location.origin && !!navigator.credentials?.get && !!crypto.subtle;
  const [hold, setHold] = useState(false);
  const [reason, setReason] = useState("");
  const [code, setCode] = useState("");
  const [receipt, setReceipt] = useState<ApprovalResult>();
  const [rejected, setRejected] = useState("");
  const action = useMutation({
    async mutationFn(choice: "approve" | "activate" | "reject") {
      if (choice === "reject") {
        const result = await world.reject(id, {
          reason: reason.trim(),
          ...(code.trim() && { reason_code: code.trim() }),
        });
        setRejected(result.already_rejected ? "Proposal already rejected." : "Proposal rejected.");
      } else if (choice === "activate") {
        setReceipt(await world.activate(id));
      } else {
        if (!signer_id || !digest || !key) throw new Error("A reviewed candidate and passkey are required.");
        const challenge = await world.challenge(id, { signer_id, reviewed_candidate_digest: digest });
        if (
          challenge.statement.signer_id !== signer_id ||
          challenge.proposal_id !== id ||
          challenge.review.candidate_digest !== digest
        ) {
          throw new Error("The signing challenge changed. Refresh the proposal and review it again.");
        }
        const signer = challenge.signer_principal;
        const binding = signer?.webauthn ?? key;
        if (signer?.algorithm !== "webauthn-es256-v1" || !binding) {
          throw new Error("The signing challenge requires a WebAuthn ES256 passkey principal.");
        }
        const attestation = await signApprovalStatementWebAuthn(challenge.statement, binding);
        setReceipt(await world.approve(id, { attestation, hold, reviewed_candidate_digest: digest }));
      }
      await refresh();
    },
  });
  const activation = receipt && ("activation" in receipt ? receipt.activation : receipt);
  const accepted = activation && "status" in activation && activation.status === "accepted";
  const bind = (
    <Link className="underline" to={"/i/" + instance + "/passkey"}>
      Manage passkey binding
    </Link>
  );
  return (
    <Panel title="Cloud decision">
      <fieldset disabled={action.isPending} className={stack}>
        {loading ? (
          "Checking principal..."
        ) : signer_id ? (
          <p>
            {signer_id} · {ready ? "Passkey ready" : "Passkey unavailable here"} · {bind}
          </p>
        ) : (
          <p>
            {error ? "Could not load your binding." : "No bound principal."} {bind}
          </p>
        )}
        {rejected ? (
          <p role="status">{rejected}</p>
        ) : accepted ? (
          <p role="status">
            Accepted ·{" "}
            <Link className="underline" to={"/i/" + instance + "/graph"}>
              State graph
            </Link>{" "}
            ·{" "}
            <Link className="underline" to={"/i/" + instance + "/ledger"}>
              View Ledger
            </Link>
          </p>
        ) : receipt ? (
          <div role="status" className="space-y-2">
            {"signer_id" in receipt ? (
              <>
                <p>
                  Approval recorded by {receipt.signer_id} ·{" "}
                  {receipt.not_activated ?? receipt.activation?.status}
                </p>
                {receipt.not_activated === "held" && (
                  <button className={primary} onClick={() => action.mutate("activate")}>
                    Activate
                  </button>
                )}
                {receipt.not_activated === "approvals_remaining" && (
                  <p>Approvals remaining: {receipt.approvals_remaining}</p>
                )}
              </>
            ) : (
              <p>Activation status: {receipt.status}</p>
            )}
          </div>
        ) : (
          canDecide &&
          signer_id && (
            <>
              {ready && (
                <div className="flex flex-wrap items-center gap-3">
                  <button className={primary} disabled={!digest} onClick={() => action.mutate("approve")}>
                    Approve with passkey
                  </button>
                  <label>
                    <input type="checkbox" checked={hold} onChange={(e) => setHold(e.target.checked)} /> Hold
                    activation
                  </label>
                </div>
              )}
              {isAuthor ? (
                <div className="space-y-1">
                  <p>Authors cannot reject their own proposals. Withdraw via the CLI or MCP instead.</p>
                  <p className="text-xs text-zinc-400">
                    Normal proposals require an independent signer. Principal lifecycle proposals may require
                    the author to co-sign.
                  </p>
                </div>
              ) : (
                <form
                  className="space-y-3 border-t border-zinc-800 pt-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (reason.trim()) action.mutate("reject");
                  }}
                >
                  <p>
                    Rejection uses your authenticated Cloud principal session. No separate passkey signature is
                    collected.
                  </p>
                  <div className="grid gap-3 md:grid-cols-[2fr_1fr]">
                    <label>
                      Rejection reason
                      <input
                        className={input}
                        required
                        maxLength={1000}
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                      />
                    </label>
                    <label>
                      Reason code (optional)
                      <input className={input} value={code} onChange={(e) => setCode(e.target.value)} />
                    </label>
                  </div>
                  <button
                    className={button + " text-red-300"}
                    disabled={!reason.trim() || reason.length > 1000}
                  >
                    Reject proposal
                  </button>
                </form>
              )}
            </>
          )
        )}
        {action.error && <Alert>{failure(action.error)}</Alert>}
      </fieldset>
    </Panel>
  );
}
