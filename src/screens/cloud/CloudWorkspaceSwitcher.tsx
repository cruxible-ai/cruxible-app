import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { ApiError } from "@/api/data-source";
import { useCloud, useCloudSession } from "@/cloud/CloudAuthContext";
import { Alert, button, Card, input, primary } from "./ui";

export function CloudGate({ children, device = false }: { children: ReactNode; device?: boolean }) {
  const auth = useCloud();
  const { pathname, search, hash } = useLocation();
  const { orgId } = useParams();
  const [failed, setFailed] = useState(false);
  const next = pathname + search + hash;
  if (!auth.session || (device && auth.status === "cookie_only")) {
    return <Navigate replace to={next === "/" ? "/login" : "/login?next=" + encodeURIComponent(next)} />;
  }
  if (orgId && orgId !== auth.session.org_id)
    return (
      <Card title="Organization mismatch">
        <p>
          This proposal belongs to {orgId}. You are signed in to {auth.session.org_id}.
        </p>
        <Link className="underline" to={"/login?next=" + encodeURIComponent(next)}>
          Sign in with another account
        </Link>
        {auth.status === "authenticated" && <CloudWorkspaceSwitcher />}
      </Card>
    );
  if (auth.status === "cookie_only")
    return (
      <Card title="Cloud session">
        <div className="break-all">
          <p>{auth.principal?.email ?? auth.session.user_id}</p>
          <p className="font-mono">{auth.session.org_id}</p>
        </div>
        <p role="status">Your browser session is active. Sign in again to open this workspace.</p>
        <button
          className={primary}
          onClick={() => auth.login(auth.session!.provider, next).catch(() => setFailed(true))}
        >
          Sign in to restore write session
        </button>
        <Link className="block underline" to={"/login?next=" + encodeURIComponent(next)}>
          Sign in with another account
        </Link>
        {failed && <Alert>Could not start sign-in. Try again.</Alert>}
      </Card>
    );
  return children;
}

function useInstances() {
  const { client, session } = useCloudSession();
  return useQuery({
    queryKey: ["instances", session.org_id],
    queryFn: () => client.instances(session.org_id),
    retry: false,
    retryOnMount: false,
  });
}
const worldPath = (id: string) => "/i/" + encodeURIComponent(id);
export function CloudRoot() {
  const instances = useInstances();
  const ready = instances.data?.instances.find((item) => item.status === "ready");
  if (ready) return <Navigate replace to={worldPath(ready.instance_id)} />;
  return (
    <Card title="Open a hosted world">
      {instances.isPending ? "Finding hosted worlds..." : <CloudWorkspaceSwitcher manual />}
    </Card>
  );
}

export function CloudWorkspaceSwitcher({ manual = false }: { manual?: boolean }) {
  const { session, principal, logout, status } = useCloudSession();
  const { instanceId } = useParams();
  const navigate = useNavigate();
  const instances = useInstances();
  const [failed, setFailed] = useState(false);
  const [id, setId] = useState("");
  const worlds = instances.data?.instances ?? [];
  const denied = instances.error instanceof ApiError && instances.error.status === 403;
  return (
    <div className="space-y-2 break-all text-xs text-zinc-400">
      <div className="text-zinc-200">{principal?.email ?? session.user_id}</div>
      <div className="font-mono">{session.org_id}</div>
      {instanceId && (
        <select
          aria-label="Hosted world"
          className={input}
          value={instanceId}
          onChange={(e) => navigate(worldPath(e.target.value))}
        >
          {!worlds.some((w) => w.instance_id === instanceId) && <option>{instanceId}</option>}
          {worlds.map((w) => (
            <option key={w.instance_id} value={w.instance_id} disabled={w.status !== "ready"}>
              {w.instance_id} · {w.status}
            </option>
          ))}
        </select>
      )}
      {denied ? (
        <p>Only owners can list worlds. Open a world by ID.</p>
      ) : instances.error ? (
        <p>Could not list hosted worlds.</p>
      ) : (
        manual && <p>No ready worlds found.</p>
      )}
      {(manual || denied) && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            navigate(worldPath(id.trim()));
          }}
          className="flex items-end gap-1"
        >
          <input
            aria-label="Instance ID"
            placeholder="Instance ID"
            className={input}
            required
            pattern="[a-zA-Z0-9_\-]+"
            value={id}
            onChange={(e) => setId(e.target.value)}
          />
          <button className={button}>Open</button>
        </form>
      )}
      {status === "authenticated" && (
        <button className="underline hover:text-white" onClick={() => logout().catch(() => setFailed(true))}>
          Sign out
        </button>
      )}
      {failed && <Alert>Sign-out failed. Try again.</Alert>}
    </div>
  );
}
