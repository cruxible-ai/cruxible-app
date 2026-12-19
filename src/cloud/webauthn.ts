import type { Schemas } from "@/api/schemas";
import type { ApprovalStatement } from "./types";

type Binding = Schemas["WebAuthnCredentialBinding"];
type MintTerms = Pick<
  Schemas["RuntimeCredentialMintStatement"],
  "instance_id" | "principal_id" | "permission_mode" | "label"
>;
const encoder = new TextEncoder();
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export function b64urlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
export function b64urlDecode(text: string) {
  if (/[^A-Za-z0-9_-]/.test(text) || text.length % 4 === 1) throw new Error("Invalid base64url.");
  const bytes = Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
  if (b64urlEncode(bytes) !== text) throw new Error("Non-canonical base64url.");
  return bytes;
}

function normalize(value: string) {
  if (/[\ud800-\udfff]/u.test(value)) throw new Error("Invalid Unicode surrogate.");
  return value.normalize("NFC");
}
function canonical(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(normalize(value));
  if (value === null || typeof value === "boolean" || Number.isSafeInteger(value))
    return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + Array.from(value, canonical).join(",") + "]";
  if (
    typeof value !== "object" ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
  ) {
    throw new Error("Expected JSON with safe integers only.");
  }
  // Hex preserves byte ordering. Emit members directly so numeric names stay sorted too.
  const entries = Object.entries(value)
    .map(([name, v]) => {
      const key = normalize(name);
      return { key, order: hex(encoder.encode(key)), v };
    })
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  return (
    "{" +
    entries
      .map(({ key, v }, i) => {
        if (entries[i - 1]?.key === key) throw new Error("Duplicate normalized key.");
        return JSON.stringify(key) + ":" + canonical(v);
      })
      .join(",") +
    "}"
  );
}
export const canonicalBytes = (value: unknown) => encoder.encode(canonical(value));
export const formatCanonicalUtc = (date = new Date()) => date.toISOString().replace(/\.\d{3}Z$/, "+00:00");

function pointHex(bytes: Uint8Array) {
  if (bytes.length !== 65 || bytes[0] !== 4) throw new Error("Expected an uncompressed P-256 key.");
  return hex(bytes);
}
export function extractP256PublicKeyHexFromSpki(spkiDer: ArrayBuffer | Uint8Array) {
  const bytes = new Uint8Array(spkiDer);
  // With these two OIDs, DER lengths and unused-bit count have one valid encoding:
  // SEQUENCE { SEQUENCE { id-ecPublicKey, prime256v1 }, BIT STRING (0 unused bits) }.
  if (hex(bytes.subarray(0, 26)) !== "3059301306072a8648ce3d020106082a8648ce3d030107034200") {
    throw new Error("Expected an ES256 P-256 public key.");
  }
  return pointHex(bytes.subarray(26));
}

// Decode the definite-length CBOR subset needed for passkey attestation.
function readCbor(bytes: Uint8Array, offset = 0) {
  let pos = offset;
  function take(n: number) {
    if (pos + n > bytes.length) throw new Error("Truncated passkey data.");
    pos += n;
    return bytes.subarray(pos - n, pos);
  }
  function read(depth: number): unknown {
    if (depth > 8) throw new Error("Passkey data nested too deeply.");
    const head = take(1)[0]!;
    if (head === 0xf4) return false;
    if (head === 0xf5) return true;
    if (head === 0xf6) return null;
    let n = head & 31;
    if (n > 26) throw new Error("Unsupported CBOR length.");
    if (n >= 24) n = take(1 << (n - 24)).reduce((v, b) => 256 * v + b, 0);
    switch (head >> 5) {
      case 0:
        return n;
      case 1:
        return -1 - n;
      case 2:
        return take(n);
      case 3:
        return new TextDecoder("utf-8", { fatal: true }).decode(take(n));
      case 4:
        for (let i = 0; i < n; i++) read(depth + 1);
        return null;
      case 5: {
        const map = new Map<unknown, unknown>();
        for (let i = 0; i < n; i++) {
          const key = read(depth + 1);
          if (map.has(key)) throw new Error("Duplicate CBOR key.");
          map.set(key, read(depth + 1));
        }
        return map;
      }
      default:
        throw new Error("Unsupported passkey data.");
    }
  }
  const map = read(0);
  if (!(map instanceof Map)) throw new Error("Expected a CBOR map.");
  return map;
}

export function extractP256PublicKeyHexFromAttestationObject(object: ArrayBuffer | Uint8Array) {
  const data = readCbor(new Uint8Array(object)).get("authData");
  // rpIdHash, flags, counter, AAGUID, 2-byte credential ID length, credential ID, COSE_Key.
  if (!(data instanceof Uint8Array) || data.length < 55 || !(data[32]! & 0x40))
    throw new Error("Missing attested credential.");
  const key = readCbor(data, 55 + 256 * data[53]! + data[54]!);
  const x = key.get(-2),
    y = key.get(-3);
  if (
    key.get(1) !== 2 ||
    key.get(3) !== -7 ||
    key.get(-1) !== 1 ||
    !(x instanceof Uint8Array) ||
    !(y instanceof Uint8Array) ||
    x.length !== 32 ||
    y.length !== 32
  ) {
    throw new Error("Expected an EC2 ES256 P-256 credential.");
  }
  return pointHex(Uint8Array.of(4, ...x, ...y));
}

function validateSignature(sig: Uint8Array) {
  // P-256 r and s each fit in 33 bytes including a possible DER sign byte.
  const invalid = new Error("Invalid DER passkey signature.");
  if (sig[0] !== 0x30 || sig[1] !== sig.length - 2) throw invalid;
  let pos = 2;
  for (let i = 0; i < 2; i++) {
    if (sig[pos++] !== 2) throw invalid;
    const len = sig[pos++]!;
    const first = sig[pos]!;
    if (
      !len ||
      len > 33 ||
      pos + len > sig.length ||
      first >= 128 ||
      (len === 33 && first !== 0) ||
      (first === 0 && (len === 1 || sig[pos + 1]! < 128))
    )
      throw invalid;
    pos += len;
  }
  if (pos !== sig.length) throw invalid;
}

function checkBrowser(method: "create" | "get") {
  if (!navigator.credentials?.[method] || !crypto.subtle) {
    throw new Error("Passkeys require a WebAuthn browser and a secure origin (HTTPS or localhost).");
  }
}
async function ceremony(run: () => Promise<Credential | null>) {
  try {
    const result = await run();
    if (!result || result.type !== "public-key") throw new Error("No passkey returned.");
    return result as PublicKeyCredential;
  } catch (error) {
    switch ((error as Error)?.name) {
      case "NotAllowedError":
        throw new Error("Passkey request cancelled or timed out. Try again.");
      case "SecurityError":
        throw new Error("Passkey access blocked. Check the origin and relying party ID.");
      case "NotSupportedError":
        throw new Error("This browser or authenticator does not support ES256 passkeys.");
      default:
        throw error;
    }
  }
}

export async function enrollWebAuthnPasskey(options: {
  principalId: string;
  displayName: string;
  rpId: string;
  origin: string;
  requireUserVerification: boolean;
}): Promise<Schemas["PrincipalRecord"]> {
  const { principalId, displayName, rpId, origin, requireUserVerification } = options;
  if (!/^[a-z][a-z0-9_.-]{0,127}$/.test(principalId)) {
    throw new Error(
      "Invalid principal ID. Start with a lowercase letter and use only lowercase letters, digits, dots, underscores or hyphens (128 characters max).",
    );
  }
  if (principalId === "daemon") throw new Error('Invalid principal ID. "daemon" is reserved.');
  checkBrowser("create");
  if (origin !== window.location.origin) throw new Error("Use the current browser origin for this passkey.");
  const credential = await ceremony(() =>
    navigator.credentials.create({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { id: rpId, name: "Cruxible" },
        user: { id: crypto.getRandomValues(new Uint8Array(32)), name: principalId, displayName },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        authenticatorSelection: {
          userVerification: requireUserVerification ? "required" : "preferred",
          residentKey: "preferred",
        },
        attestation: "none",
      },
    }),
  );
  const response = credential.response as AuthenticatorAttestationResponse;
  const algorithm = response.getPublicKeyAlgorithm?.();
  if (algorithm !== undefined && algorithm !== -7) throw new Error("Expected an ES256 (alg -7) passkey.");
  const spki = response.getPublicKey?.();
  return {
    tag: "playbill-principal-v1",
    principal_id: principalId,
    kind: "ordinary",
    algorithm: "webauthn-es256-v1",
    public_key: spki
      ? extractP256PublicKeyHexFromSpki(spki)
      : extractP256PublicKeyHexFromAttestationObject(response.attestationObject),
    status: "active",
    webauthn: {
      rp_id: rpId,
      origin,
      credential_id: b64urlEncode(new Uint8Array(credential.rawId)),
      require_user_verification: requireUserVerification,
    },
  };
}

async function assertion(statement: unknown, binding: Binding) {
  checkBrowser("get");
  if (binding.origin !== window.location.origin) {
    throw new Error("This passkey is registered for a different console origin.");
  }
  const challenge = await crypto.subtle.digest("SHA-256", canonicalBytes(statement));
  const credential = await ceremony(() =>
    navigator.credentials.get({
      publicKey: {
        challenge,
        rpId: binding.rp_id,
        allowCredentials: [{ type: "public-key", id: b64urlDecode(binding.credential_id) }],
        userVerification: binding.require_user_verification !== false ? "required" : "preferred",
      },
    }),
  );
  const response = credential.response as AuthenticatorAssertionResponse;
  const signature = new Uint8Array(response.signature);
  validateSignature(signature);
  const credential_id = b64urlEncode(new Uint8Array(credential.rawId));
  if (credential_id !== binding.credential_id) throw new Error("Unexpected passkey credential.");
  return {
    algorithm: "webauthn-es256-v1" as const,
    signature: b64urlEncode(signature),
    webauthn: {
      credential_id,
      authenticator_data: b64urlEncode(new Uint8Array(response.authenticatorData)),
      client_data_json: b64urlEncode(new Uint8Array(response.clientDataJSON)),
    },
  };
}

export async function signRuntimeCredentialMintWebAuthn(
  terms: MintTerms,
  binding: Binding,
): Promise<Schemas["RuntimeCredentialPrincipalProofV2"]> {
  const { instance_id, principal_id, permission_mode, label } = terms;
  const statement = {
    tag: "cruxible-runtime-credential-mint-v1" as const,
    instance_id,
    principal_id,
    permission_mode,
    label,
    issued_at: formatCanonicalUtc(),
    nonce: hex(crypto.getRandomValues(new Uint8Array(16))),
  };
  return { tag: "cruxible-runtime-credential-proof-v2", statement, ...(await assertion(statement, binding)) };
}

export async function signApprovalStatementWebAuthn(
  statement: ApprovalStatement,
  binding: Binding,
): Promise<Schemas["ApprovalAttestationV2"]> {
  const { signer_id, signing_semantic_root, payload_digest } = statement;
  if (
    statement.tag !== "playbill-attest-v1" ||
    !signer_id ||
    !signing_semantic_root ||
    !payload_digest ||
    Object.keys(statement).length !== 4
  )
    throw new Error("Unexpected approval statement.");
  return {
    tag: "cruxible-attest-v2",
    signer_id,
    signing_semantic_root,
    payload_digest,
    ...(await assertion(statement, binding)),
  };
}
