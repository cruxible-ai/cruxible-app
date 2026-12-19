import { ApiError } from "@/api/data-source";
import type { Schemas } from "@/api/schemas";
import type {
  ApprovalChallenge,
  DeviceAuthorizeResponse,
  HostedInstanceMetadata,
  HumanSession,
  LoginCallbackResponse,
  LoginStartResponse,
  OAuthProvider,
  PrincipalBindingMetadata,
  ProviderSecretMetadata,
  SessionReadResponse,
} from "./types";

export class CloudSessionHeaderMissingError extends Error {
  constructor() {
    super("Sign in again to restore your write session.");
    this.name = "CloudSessionHeaderMissingError";
  }
}

type Secret = Pick<ProviderSecretMetadata, "realm" | "name">;
type SecretResult = { provider_secret: ProviderSecretMetadata };
type CredentialResult = Schemas["RuntimeCredentialResult"];
export type ApprovalResult = Schemas["ApprovalReceipt" | "ActivationReceipt" | "ProposalRecompiled"];
const control = "/api/v1/control-plane";
function segment(value: string) {
  if (!value || value === "." || value === "..") throw new Error("Invalid path component.");
  return encodeURIComponent(value);
}

export function createCloudClient(
  baseUrl: string,
  getToken: () => string | null,
  onRejected?: (code: string | null) => void,
) {
  async function request<T>(path: string, method = "GET", body?: unknown, anonymous = false): Promise<T> {
    const headers = new Headers({ Accept: "application/json" });
    if (method !== "GET" && !anonymous) {
      const token = getToken();
      if (!token) throw new CloudSessionHeaderMissingError();
      headers.set("X-Cruxible-Session", token);
    }
    if (body !== undefined) headers.set("Content-Type", "application/json");
    const response = await fetch(baseUrl + path, {
      method,
      headers,
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const error = new ApiError(response.status, (await response.json().catch(() => null)) ?? {});
      if (
        !anonymous &&
        (error.status === 401 ||
          (error.status === 403 && error.errorCode === "human_session_header_required"))
      ) {
        onRejected?.(error.errorCode);
      }
      throw error;
    }
    return response.json();
  }
  const instances = (org: string) => control + "/orgs/" + segment(org) + "/instances";
  return {
    login: (provider: OAuthProvider, redirect_uri: string) =>
      request<LoginStartResponse>(control + "/auth/login/" + provider, "POST", { redirect_uri }, true),
    callback: (
      provider: OAuthProvider,
      body: { code: string; state: string; redirect_uri: string; invite_code?: string },
    ) =>
      request<LoginCallbackResponse>(
        control + "/auth/callback/" + provider,
        "POST",
        { ...body, response_mode: "json" },
        true,
      ),
    session: () => request<SessionReadResponse>(control + "/auth/session"),
    logout: () => request<{ session: HumanSession }>(control + "/auth/logout", "POST"),
    authorize: (user_code: string, decision: DeviceAuthorizeResponse["decision"]) =>
      request<DeviceAuthorizeResponse>(control + "/auth/device/authorize", "POST", { user_code, decision }),
    instances: (org: string) => request<{ instances: HostedInstanceMetadata[] }>(instances(org)),
    world(org: string, instance: string) {
      const hosted = instances(org) + "/" + segment(instance);
      const bindings = hosted + "/principal-bindings";
      const secrets = hosted + "/provider-secrets";
      const secret = (s: Secret) => secrets + "/" + segment(s.realm) + "/" + segment(s.name);
      const runtime = "/api/v1/" + segment(instance);
      const credentials = runtime + "/runtime/credentials";
      const proposal = (id: string) => runtime + "/proposals/" + segment(id);
      return {
        bindings: () => request<{ principal_bindings: PrincipalBindingMetadata[] }>(bindings),
        revokeBinding: (id: string) =>
          request<{ principal_binding: PrincipalBindingMetadata }>(
            bindings + "/" + segment(id) + "/revoke",
            "POST",
          ),
        credentials: () => request<Schemas["RuntimeCredentialListResult"]>(credentials),
        mint: (body: Schemas["RuntimeCredentialCreateRequest"]) =>
          request<CredentialResult>(credentials, "POST", body),
        rotate: (id: string, body: Schemas["RuntimeCredentialRotateRequest"]) =>
          request<CredentialResult>(credentials + "/" + segment(id) + "/rotate", "POST", body),
        revoke: (id: string, body: { dry_run?: boolean; at?: string } = {}) =>
          request<CredentialResult>(credentials + "/" + segment(id) + "/revoke", "POST", body),
        propose: (body: Schemas["ProposePrincipalRequest"]) =>
          request<{ proposal: { admission: { proposal_id: string } } }>(
            runtime + "/principals/proposals",
            "POST",
            body,
          ),
        challenge: (id: string, body: Schemas["ApprovalChallengeRequest"]) =>
          request<ApprovalChallenge>(proposal(id) + "/approval-challenge", "POST", body),
        approve: (id: string, body: Schemas["ApprovalRequest"]) =>
          request<ApprovalResult>(proposal(id) + "/approvals", "POST", body),
        activate: (id: string) =>
          request<Schemas["ActivationReceipt" | "ProposalRecompiled"]>(
            proposal(id) + "/activate",
            "POST",
            {},
          ),
        reject: (id: string, body: Schemas["ProposalRejectRequest"]) =>
          request<Schemas["ProposalRejectResult"]>(proposal(id) + "/reject", "POST", body),
        secrets: (pending: boolean) =>
          request<{ provider_secrets: ProviderSecretMetadata[] }>(
            secrets + (pending ? "?include_pending_deletion=true" : ""),
          ),
        createSecret: (body: Secret & { secret_value: string; description?: string }) =>
          request<SecretResult>(secrets, "POST", body),
        rotateSecret: (s: Secret, secret_value: string, expected_epoch: string) =>
          request<SecretResult>(secret(s), "PUT", { secret_value, expected_epoch }),
        deleteSecret: (s: Secret, days: number) =>
          request<SecretResult>(secret(s) + "?recovery_window_days=" + days, "DELETE"),
        restoreSecret: (s: Secret) => request<SecretResult>(secret(s) + "/restore", "POST"),
      };
    },
  };
}
