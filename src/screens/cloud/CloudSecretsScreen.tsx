import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/api/data-source";
import { useCloudSession } from "@/cloud/CloudAuthContext";
import { useWorld } from "@/cloud/hooks";
import type { ProviderSecretMetadata } from "@/cloud/types";
import { Panel } from "@/components/Panel";
import { Alert, button, input, primary, stack } from "./ui";

type Edit = { kind: "create" } | { kind: "rotate" | "delete" | "restore"; secret: ProviderSecretMetadata };

export function CloudSecretsScreen() {
  const { principal } = useCloudSession();
  const { world, instance } = useWorld();
  const cache = useQueryClient();
  const [pending, setPending] = useState(false);
  const [edit, setEdit] = useState<Edit>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [denied, setDenied] = useState(false);
  const forbidden = denied || Boolean(principal?.org_role && principal.org_role !== "owner");
  const secrets = useQuery({
    queryKey: ["provider-secrets", instance, pending],
    queryFn: () => world.secrets(pending),
    enabled: !forbidden,
    retry: false,
  });
  if (forbidden || (secrets.error instanceof ApiError && secrets.error.status === 403)) {
    return <Panel title="Provider secrets">Only organization owners can manage provider secrets.</Panel>;
  }
  if (secrets.error) {
    const message = secrets.error instanceof ApiError ? secrets.error.message : "Could not load provider secrets.";
    return <Alert>{message}</Alert>;
  }
  function open(next: Edit) {
    setEdit(next);
    setError("");
    setMessage("");
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!edit || busy) return;
    // Keep write-only values out of React state, mutation variables and query caches.
    const data = new FormData(e.currentTarget);
    e.currentTarget.reset();
    setEdit(undefined);
    setBusy(true);
    try {
      switch (edit.kind) {
        case "create": {
          const description = String(data.get("description")).trim();
          await world.createSecret({
            realm: String(data.get("realm")).trim(),
            name: String(data.get("name")).trim(),
            ...(description && { description }),
            secret_value: String(data.get("value")),
          });
          break;
        }
        case "rotate":
          if (!edit.secret.current_epoch) throw new Error("Missing secret epoch.");
          await world.rotateSecret(edit.secret, String(data.get("value")), edit.secret.current_epoch);
          break;
        case "delete":
          await world.deleteSecret(edit.secret, Number(data.get("days")));
          break;
        case "restore":
          await world.restoreSecret(edit.secret);
          break;
      }
      await cache.invalidateQueries({ queryKey: ["provider-secrets", instance] });
      setMessage(edit.kind === "delete" ? "Secret scheduled for deletion." : "Secret saved.");
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) {
        setDenied(true);
      } else {
        // A validation response may repeat the submitted value. Never render it.
        const value = String(data.get("value") ?? "");
        const message = e instanceof ApiError ? e.message : "";
        const safeMessage = value ? message.replaceAll(value, "[redacted]") : message;
        setError(
          !safeMessage || safeMessage === "[redacted]"
            ? "Could not save the change. Check the current metadata and try again."
            : safeMessage,
        );
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className={stack + " max-w-4xl"}>
      <h1 className="text-xl text-white">Provider secrets</h1>
      <div className="flex items-center gap-4">
        {secrets.data && !edit && (
          <button className={primary} onClick={() => open({ kind: "create" })}>
            Create secret
          </button>
        )}
        <label>
          <input
            type="checkbox"
            checked={pending}
            disabled={!!edit}
            onChange={(e) => setPending(e.target.checked)}
          />{" "}
          Show pending deletion
        </label>
      </div>
      {edit && (
        <Panel title={edit.kind === "create" ? "New secret" : edit.secret.ref}>
          <form className={stack} onSubmit={submit}>
            {edit.kind === "create" && (
              <div className="grid gap-3 md:grid-cols-3">
                <label>
                  Realm
                  <input className={input} name="realm" required />
                </label>
                <label>
                  Name
                  <input className={input} name="name" required />
                </label>
                <label>
                  Description
                  <input className={input} name="description" />
                </label>
              </div>
            )}
            {(edit.kind === "create" || edit.kind === "rotate") && (
              <label className="block">
                Secret value
                <input className={input} name="value" type="password" autoComplete="new-password" required />
              </label>
            )}
            {edit.kind === "delete" && (
              <>
                <p>
                  Schedule deletion of {edit.secret.ref}? You can restore it only during the recovery window.
                </p>
                <label className="block">
                  Recovery window (days)
                  <input
                    className={input}
                    type="number"
                    name="days"
                    min="7"
                    max="30"
                    defaultValue="7"
                    required
                  />
                </label>
              </>
            )}
            <div className="flex gap-2">
              <button className={primary}>Confirm {edit.kind}</button>
              <button type="reset" className={button} onClick={() => setEdit(undefined)}>
                Cancel
              </button>
            </div>
          </form>
        </Panel>
      )}
      {error && <Alert>{error}</Alert>}
      <p role="status">{busy ? "Saving..." : secrets.isPending ? "Loading secrets..." : message}</p>
      {secrets.data?.provider_secrets.length === 0 && <p>No secrets to display.</p>}
      {secrets.data?.provider_secrets.map((secret) => (
        <Panel key={secret.provider_secret_id} title={secret.ref} meta={secret.status}>
          <p>{secret.description}</p>
          <p className="break-all font-mono text-xs text-zinc-400">
            Epoch {secret.current_epoch ?? "pending"} · Updated {secret.updated_at}
          </p>
          {secret.scheduled_deletion_at && (
            <p className="text-amber-300">Scheduled deletion: {secret.scheduled_deletion_at}</p>
          )}
          <fieldset className="mt-3 flex gap-2" disabled={!!edit || !!secret.pending_operation}>
            {secret.status === "active" && (
              <>
                <button
                  className={button}
                  disabled={!secret.current_epoch}
                  onClick={() => open({ kind: "rotate", secret })}
                >
                  Rotate
                </button>
                <button className={button + " text-red-300"} onClick={() => open({ kind: "delete", secret })}>
                  Delete
                </button>
              </>
            )}
            {secret.status === "pending_deletion" && (
              <button className={button} onClick={() => open({ kind: "restore", secret })}>
                Restore
              </button>
            )}
          </fieldset>
        </Panel>
      ))}
    </fieldset>
  );
}
