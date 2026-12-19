import { afterEach, it, expect, vi } from "vitest";
import { mockPasskey, principal, statement } from "@/test/passkey";
import {
  b64urlDecode,
  b64urlEncode,
  canonicalBytes,
  enrollWebAuthnPasskey,
  extractP256PublicKeyHexFromAttestationObject,
  extractP256PublicKeyHexFromSpki,
  formatCanonicalUtc,
  signApprovalStatementWebAuthn,
  signRuntimeCredentialMintWebAuthn,
} from "./webauthn";

afterEach(() => vi.unstubAllGlobals());
const terms = {
  instance_id: "inst_123",
  principal_id: "reviewer",
  permission_mode: "graph_write",
  label: "reviewer",
} as const;
const digest = async (value: unknown) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", canonicalBytes(value)));
it("matches both Core 0.8.2 Python challenge vectors and its UTC format", async () => {
  await mockPasskey();
  const issued_at = formatCanonicalUtc(new Date("2026-12-19T17:00:00.125Z"));
  expect(issued_at).toBe("2026-12-19T17:00:00+00:00");
  expect(b64urlEncode(await digest(statement))).toBe("LzXXGDRYLTSKSDEAAGRyfJIGgM5KvFz6ZSLgr1yf9m8");
  expect(
    b64urlEncode(
      await digest({
        tag: "cruxible-runtime-credential-mint-v1",
        ...terms,
        issued_at,
        nonce: "0123456789abcdef0123456789abcdef",
      }),
    ),
  ).toBe("CcpXwUvss0hPIIAy6LPtpa5jenkcF9Bswp8NJnQML2k");
});
it("emits NFC and UTF-8 order at every depth, including numeric keys", () => {
  expect(
    new TextDecoder().decode(canonicalBytes({ "😀": 1, "\ue000": [{ "2": null, "10": "e\u0301" }] })),
  ).toBe('{"\ue000":[{"10":"é","2":null}],"😀":1}');
  for (const bad of [1.5, NaN, Infinity, "\ud800", { "\udc01": true }, { é: 1, "e\u0301": 2 }])
    expect(() => canonicalBytes(bad)).toThrow();
});
it("checks canonical unpadded base64url", () => {
  expect(b64urlEncode(b64urlDecode("-_8"))).toBe("-_8");
  for (const bad of ["AQ==", "A", "+/8", "AB", "AQ ", "-_9"]) expect(() => b64urlDecode(bad)).toThrow();
});
const enrollment = {
  principalId: "reviewer",
  displayName: "Reviewer",
  rpId: location.hostname,
  origin: location.origin,
  requireUserVerification: true,
};
it.each(["Reviewer", "two words", "daemon", "1user", "a".repeat(129)])(
  "refuses invalid principal ID %s before creating a credential",
  async (principalId) => {
    const { create } = await mockPasskey();
    await expect(enrollWebAuthnPasskey({ ...enrollment, principalId })).rejects.toThrow(/Invalid principal ID/);
    expect(create).not.toHaveBeenCalled();
  },
);
it("refuses a reported RS256 algorithm even with a P-256 SPKI", async () => {
  const { create, spki } = await mockPasskey();
  const response = { getPublicKey: () => spki, getPublicKeyAlgorithm: () => -257 };
  create.mockResolvedValueOnce({ type: "public-key", rawId: new ArrayBuffer(3), response });
  await expect(enrollWebAuthnPasskey(enrollment)).rejects.toThrow("Expected an ES256 (alg -7) passkey.");
});
it("extracts a real P-256 SPKI, rejects P-384 and enrolls only ES256", async () => {
  const { create, raw, spki } = await mockPasskey();
  const public_key = Array.from(new Uint8Array(raw), (byte) => byte.toString(16).padStart(2, "0")).join("");
  expect(extractP256PublicKeyHexFromSpki(spki)).toBe(public_key);
  const other = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, [
    "sign",
    "verify",
  ]);
  const invalid = await crypto.subtle.exportKey("spki", other.publicKey);
  expect(() => extractP256PublicKeyHexFromSpki(invalid)).toThrow();
  const record = await enrollWebAuthnPasskey(enrollment);
  expect(record).toEqual({ ...principal, public_key });
  expect(create.mock.calls[0]![0].publicKey).toMatchObject({
    rp: { id: location.hostname, name: "Cruxible" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    attestation: "none",
  });
});
it("decodes attested COSE EC2 and rejects incorrect key types, algorithms and curves", () => {
  function object(kty = 2, alg = 38, curve = 1) {
    const data = new Uint8Array(55);
    data[32] = 64;
    const auth = [
      ...data,
      165,
      1,
      kty,
      3,
      alg,
      32,
      curve,
      33,
      88,
      32,
      ...new Uint8Array(32).fill(7),
      34,
      88,
      32,
      ...new Uint8Array(32).fill(8),
    ];
    return Uint8Array.of(161, 104, ...new TextEncoder().encode("authData"), 88, auth.length, ...auth);
  }
  expect(extractP256PublicKeyHexFromAttestationObject(object())).toBe(
    "04" + "07".repeat(32) + "08".repeat(32),
  );
  // Add attStmt with an array of false, true and null to the single-entry authData map.
  const withSimpleValues = Uint8Array.of(
    0xa2, ...object().subarray(1), 0x67, ...new TextEncoder().encode("attStmt"),
    0xa1, 0x01, 0x83, 0xf4, 0xf5, 0xf6,
  );
  expect(extractP256PublicKeyHexFromAttestationObject(withSimpleValues)).toBe(
    "04" + "07".repeat(32) + "08".repeat(32),
  );
  for (const bad of [object(1), object(2, 39), object(2, 38, 2)])
    expect(() => extractP256PublicKeyHexFromAttestationObject(bad)).toThrow();
});
it("sends the statement digests and preserves DER and assertion bytes in both v2 envelopes", async () => {
  const { get } = await mockPasskey();
  const proof = await signRuntimeCredentialMintWebAuthn(terms, principal.webauthn);
  const evidence = {
    signature: "MAYCAQECAQI",
    algorithm: "webauthn-es256-v1",
    webauthn: { credential_id: "AQID", authenticator_data: "BAU", client_data_json: "Bgc" },
  };
  expect(proof).toEqual({
    ...evidence,
    tag: "cruxible-runtime-credential-proof-v2",
    statement: {
      ...terms,
      tag: "cruxible-runtime-credential-mint-v1",
      nonce: expect.stringMatching(/^[0-9a-f]{32}$/),
      issued_at: expect.stringMatching(/\+00:00$/),
    },
  });
  expect(await signApprovalStatementWebAuthn(statement, principal.webauthn)).toEqual({
    ...statement,
    ...evidence,
    tag: "cruxible-attest-v2",
  });
  for (const [i, value] of [proof.statement, statement].entries()) {
    const req = get.mock.calls[i]![0].publicKey!;
    expect(req).toMatchObject({
      rpId: location.hostname,
      userVerification: "required",
      allowCredentials: [{ type: "public-key", id: Uint8Array.of(1, 2, 3) }],
    });
    expect(new Uint8Array(req.challenge as ArrayBuffer)).toEqual(await digest(value));
  }
});
it("refuses malformed DER and explains cancelled ceremonies", async () => {
  const { get } = await mockPasskey();
  const bad = await get({});
  bad.response.signature = Uint8Array.of(48, 6, 2, 1, 0, 2, 1, 2).buffer;
  get.mockResolvedValueOnce(bad).mockRejectedValueOnce(new DOMException("cancel", "NotAllowedError"));
  await expect(signApprovalStatementWebAuthn(statement, principal.webauthn)).rejects.toThrow(/DER/);
  await expect(signApprovalStatementWebAuthn(statement, principal.webauthn)).rejects.toThrow(/cancelled/);
});
