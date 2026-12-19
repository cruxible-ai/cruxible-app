import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useInstanceId, usePrincipals, useWhoAmI } from "@/api/hooks";
import { useCloudSession } from "./CloudAuthContext";

export function useWorld() {
  const { client, session } = useCloudSession();
  const instance = useInstanceId();
  const world = client.world(session.org_id, instance);
  const cache = useQueryClient();
  const refresh = () => cache.invalidateQueries({ predicate: (q) => q.queryKey[1] === instance });
  return { instance, world, refresh };
}

export function useBinding() {
  const { instance, world, refresh } = useWorld();
  const credentials = useQuery({ queryKey: ["credentials", instance], queryFn: world.credentials });
  const bindings = useQuery({ queryKey: ["bindings", instance], queryFn: world.bindings });
  const who = useWhoAmI();
  const principals = usePrincipals();
  // The credentials endpoint is scoped to this caller. An owner can see other users' bindings.
  const current = credentials.data?.credentials?.find((item) => !item.revoked_at);
  const binding = bindings.data?.principal_bindings.find(
    (b) => !b.revoked_at && b.runtime_credential_id === current?.credential_id,
  );
  const keys =
    principals.data?.rows.filter(
      (p) => p.status === "active" && p.algorithm === "webauthn-es256-v1" && p.webauthn,
    ) ?? [];
  const key = keys.find((p) => p.principal_id === current?.principal_id)?.webauthn;
  return {
    instance,
    world,
    refresh,
    current,
    binding,
    keys,
    key,
    actor: who.data?.actor_id,
    loading: credentials.isPending || principals.isPending,
    error: credentials.error ?? principals.error ?? bindings.error ?? who.error,
  };
}
