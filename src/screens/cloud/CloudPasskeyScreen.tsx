import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import type { Schemas } from "@/api/schemas";
import type { PermissionMode } from "@/cloud/types";
import { useBinding } from "@/cloud/hooks";
import { enrollWebAuthnPasskey, signRuntimeCredentialMintWebAuthn } from "@/cloud/webauthn";
import { Panel } from "@/components/Panel";
import { Alert, button, input, primary, stack } from "./ui";

export function CloudPasskeyScreen() {
  const { instance, world, refresh, current, binding, keys, key, actor, error, loading } = useBinding();
  const [record, setRecord] = useState<Schemas["PrincipalRecord"]>();
  const [proposal, setProposal] = useState("");
  const [selected, setSelected] = useState("");
  const [mode, setMode] = useState<PermissionMode>("graph_write");
  const principal = keys.find((p) => p.principal_id === selected) ?? keys[0];
  const action = useMutation({ mutationFn: (run: () => Promise<string>) => run() });
  const run = action.mutate;
  function enroll(form: HTMLFormElement) {
    const data = new FormData(form);
    run(async () => {
      const created = await enrollWebAuthnPasskey({
        principalId: String(data.get("principal")),
        displayName: String(data.get("display")).trim(),
        rpId: String(data.get("rp")).trim(),
        origin: String(data.get("origin")).trim(),
        requireUserVerification: data.has("verification"),
      });
      setRecord(created);
      setProposal("");
      return "Passkey created. Register the public principal before binding.";
    });
  }
  async function register() {
    const result = await world.propose({ principal: record!, proposal_name: "add-" + record!.principal_id });
    setProposal(result.proposal.admission.proposal_id);
    await refresh();
    return "Principal registration proposed.";
  }
  function bind(label: string) {
    if (!principal?.webauthn) return;
    const { principal_id, webauthn } = principal;
    run(async () => {
      const terms = { principal_id, permission_mode: mode, label: label.trim() || principal_id };
      const principal_proof = await signRuntimeCredentialMintWebAuthn(
        { ...terms, instance_id: instance },
        webauthn,
      );
      const result = await world.mint({ ...terms, principal_proof });
      if (result.status !== "minted") throw new Error("Cloud did not mint the binding.");
      await refresh();
      return "Principal bound.";
    });
  }
  async function rotate() {
    if (!key || !current?.principal_id) throw new Error("An active passkey binding is required.");
    const principal_proof = await signRuntimeCredentialMintWebAuthn(
      {
        instance_id: instance,
        principal_id: current.principal_id,
        permission_mode: current.permission_mode,
        label: current.label,
      },
      key,
    );
    const preview = await world.rotate(current.credential_id, { principal_proof });
    const at = preview.coordinate?.digest;
    if (preview.status !== "would_rotate" || !at) throw new Error("Rotation preview failed.");
    const result = await world.rotate(current.credential_id, { principal_proof, dry_run: false, at });
    if (result.status !== "rotated") throw new Error("Rotation could not be confirmed.");
    await refresh();
    return "Binding rotated.";
  }
  async function revoke() {
    await world.revokeBinding(binding!.binding_id);
    await refresh();
    return "Binding revoked.";
  }
  return (
    <fieldset className={stack + " max-w-3xl min-w-0"} disabled={action.isPending}>
      <h1 className="text-xl text-white">Passkey</h1>
      <Panel title="Current principal">
        <p className="mb-2 font-mono">
          {current
            ? [current.principal_id, current.label, current.permission_mode].join(" · ")
            : loading
              ? "Checking binding..."
              : "No active binding"}
        </p>
        {actor && <p>Runtime actor: {actor}</p>}
        {binding && <p className="mb-3 text-zinc-400">Binding {binding.binding_id}</p>}
        {error && <Alert>Could not load all principal details. {error.message}</Alert>}
        <div className="flex gap-2">
          {current && key && (
            <button className={button} onClick={() => run(rotate)}>
              Rotate binding
            </button>
          )}
          {binding && (
            <button className={button + " text-red-300"} onClick={() => run(revoke)}>
              Revoke binding
            </button>
          )}
        </div>
      </Panel>
      <Panel title="Bind an active principal">
        {!principal ? (
          <p>Register a passkey principal and have its proposal accepted first.</p>
        ) : (
          <form
            className={stack}
            onSubmit={(e) => {
              e.preventDefault();
              bind(String(new FormData(e.currentTarget).get("label")));
            }}
          >
            <div className="grid gap-3 md:grid-cols-3">
              <label>
                Principal
                <select
                  className={input}
                  value={principal.principal_id}
                  onChange={(e) => setSelected(e.target.value)}
                >
                  {keys.map((p) => (
                    <option key={p.principal_id}>{p.principal_id}</option>
                  ))}
                </select>
              </label>
              <label>
                Permission mode
                <select
                  className={input}
                  value={mode}
                  onChange={(e) => setMode(e.target.value as PermissionMode)}
                >
                  {["read_only", "governed_write", "graph_write", "admin"].map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </label>
              <label>
                Label
                <input className={input} name="label" maxLength={256} placeholder={principal.principal_id} />
              </label>
            </div>
            {current && <p>Binding replaces your current credential for this world.</p>}
            <button className={primary}>Sign &amp; bind with passkey</button>
          </form>
        )}
      </Panel>
      <Panel title="Enroll passkey">
        <form
          className={stack}
          onSubmit={(e) => {
            e.preventDefault();
            enroll(e.currentTarget);
          }}
        >
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <label htmlFor="principal">Principal ID</label>
              <input
                className={input}
                required
                id="principal"
                name="principal"
                maxLength={128}
                pattern="[a-z][a-z0-9_.\-]{0,127}"
                aria-describedby="principal-hint"
              />
              <p id="principal-hint" className="text-xs text-zinc-400">
                Start with a lowercase letter. Use lowercase letters, digits, dots, underscores or hyphens.
              </p>
            </div>
            <label>
              Display name
              <input className={input} required name="display" />
            </label>
            <label>
              RP ID
              <input className={input} required name="rp" defaultValue={window.location.hostname} />
            </label>
            <label>
              Origin
              <input className={input} name="origin" readOnly value={window.location.origin} />
            </label>
          </div>
          <label className="block">
            <input name="verification" type="checkbox" defaultChecked /> Require user verification
          </label>
          <button className={button}>Enroll passkey</button>
        </form>
        {record && (
          <div className="mt-4 space-y-3">
            <pre className="overflow-auto bg-zinc-950 p-3 text-xs">{JSON.stringify(record, null, 2)}</pre>
            <div className="flex flex-wrap items-center gap-2">
              {proposal ? (
                <Link className="underline" to={"/i/" + instance + "/p/" + encodeURIComponent(proposal)}>
                  View registration proposal
                </Link>
              ) : (
                <button className={primary} onClick={() => run(register)}>
                  Propose principal registration
                </button>
              )}
              <button
                className={button}
                onClick={() =>
                  run(async () => {
                    await navigator.clipboard.writeText(JSON.stringify(record, null, 2));
                    return "PrincipalRecord copied.";
                  })
                }
              >
                Copy PrincipalRecord JSON
              </button>
            </div>
          </div>
        )}
      </Panel>
      {action.error && <Alert>{action.error.message}</Alert>}
      <p role="status">{action.isPending ? "Waiting for confirmation..." : action.data}</p>
    </fieldset>
  );
}
