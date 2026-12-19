import { vi } from "vitest";

export const principal = {
  tag: "playbill-principal-v1",
  principal_id: "reviewer",
  kind: "ordinary",
  status: "active",
  algorithm: "webauthn-es256-v1",
  webauthn: {
    rp_id: location.hostname,
    origin: location.origin,
    credential_id: "AQID",
    require_user_verification: true,
  },
} as const;
export const statement = {
  tag: "playbill-attest-v1",
  signer_id: "reviewer",
  signing_semantic_root: "sha256:" + "a".repeat(64),
  payload_digest: "sha256:" + "b".repeat(64),
} as const;
export async function mockPasskey() {
  const { webcrypto } = await vi.importActual<{ webcrypto: Crypto }>("node:crypto");
  vi.stubGlobal("crypto", webcrypto);
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
  const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
  const credential = { type: "public-key", rawId: Uint8Array.of(1, 2, 3).buffer };
  const create = vi.fn(async (_options: CredentialCreationOptions) => ({
    ...credential,
    response: { getPublicKey: () => spki },
  }));
  const get = vi.fn(async (_options: CredentialRequestOptions) => ({
    ...credential,
    response: {
      authenticatorData: Uint8Array.of(4, 5).buffer,
      clientDataJSON: Uint8Array.of(6, 7).buffer,
      signature: Uint8Array.of(48, 6, 2, 1, 1, 2, 1, 2).buffer,
    },
  }));
  vi.stubGlobal("navigator", Object.create(navigator, { credentials: { value: { create, get } } }));
  return { create, get, raw, spki };
}
