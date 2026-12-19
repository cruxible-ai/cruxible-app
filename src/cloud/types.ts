import type { Schemas } from "@/api/schemas";

export type OAuthProvider = "github" | "google";
export interface HumanSession {
  session_id: string;
  user_id: string;
  org_id: string;
  provider: OAuthProvider;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}
export interface CloudCallbackPrincipal {
  user_id: string;
  email: string;
  display_name: string | null;
  org_id: string;
  control_domain_id: string;
  org_role: "owner" | "member" | string;
}
export interface CloudSessionPrincipal {
  principal_id: string;
  principal_type: string;
  credential_realm: string;
  org_id: string;
  role: string;
  control_domain_id: string | null;
}
export interface LoginStartResponse {
  provider: OAuthProvider;
  authorization_url: string;
  state: string;
  expires_at: string;
}
export interface LoginCallbackResponse {
  session: HumanSession;
  session_token: string;
  principal: CloudCallbackPrincipal;
  signed_up: boolean;
  granted_microcredits: number;
}
export interface SessionReadResponse {
  session: HumanSession;
  principal: CloudSessionPrincipal;
}
export interface DeviceAuthorizeResponse {
  user_code: string;
  decision: "approve" | "deny";
  status: string;
}
export interface HostedInstanceMetadata {
  instance_id: string;
  org_id: string;
  status: string;
  created_at: string;
  updated_at: string;
}
export type PermissionMode = Schemas["RuntimeCredentialMetadata"]["permission_mode"];
export interface PrincipalBindingMetadata {
  binding_id: string;
  instance_id: string;
  cloud_principal_type: string;
  cloud_principal_id: string;
  cruxible_principal_id: string;
  permission_mode: PermissionMode;
  label: string;
  runtime_credential_id: string;
  created_at: string;
  rotated_at: string | null;
  revoked_at: string | null;
  revocation_reason:
    | "binding_revoked"
    | "replaced"
    | "api_key_revoked"
    | "membership_removed"
    | "service_account_revoked"
    | "instance_decommissioned"
    | null;
  core_revocation: "revoked" | "pending" | "not_required";
}
export interface ProviderSecretMetadata {
  provider_secret_id: string;
  org_id: string;
  instance_id: string;
  realm: string;
  name: string;
  ref: string;
  current_epoch: string | null;
  description: string | null;
  status: "creating" | "active" | "pending_deletion";
  pending_operation: string | null;
  recovery_window_days: number | null;
  scheduled_deletion_at: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
export interface ApprovalStatement {
  tag: "playbill-attest-v1";
  signer_id: string;
  signing_semantic_root: string;
  payload_digest: string;
}
export type ApprovalChallenge = Omit<Schemas["ApprovalChallenge"], "statement" | "signer_principal"> & {
  statement: ApprovalStatement;
  signer_principal: Schemas["PrincipalRecord"];
};
