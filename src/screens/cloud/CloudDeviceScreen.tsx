import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ApiError } from "@/api/data-source";
import { useCloudSession } from "@/cloud/CloudAuthContext";
import type { DeviceAuthorizeResponse } from "@/cloud/types";
import { Alert, button, Card, input, primary } from "./ui";

function canonicalCode(raw: string) {
  const code = raw.toUpperCase().replace(/[\s-]/g, "");
  return code.length > 5 ? code.slice(0, 5) + "-" + code.slice(5) : code;
}

export function CloudDeviceScreen() {
  const { client, session, principal } = useCloudSession();
  const [params] = useSearchParams();
  const [raw, setRaw] = useState(params.get("user_code") ?? "");
  const code = canonicalCode(raw);
  const [result, setResult] = useState<DeviceAuthorizeResponse>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function decide(decision: DeviceAuthorizeResponse["decision"]) {
    setBusy(true);
    setError("");
    try {
      setResult(await client.authorize(code, decision));
    } catch (e) {
      const api = e instanceof ApiError ? e : null;
      setError(
        api?.status === 429 || api?.errorCode === "device_approval_rate_limited"
          ? "Too many attempts. Wait a minute and try again."
          : api?.errorCode === "expired_token"
            ? "This code expired. Request a new code on the device."
            : api?.errorCode === "device_user_code_invalid"
              ? "Invalid device code. Check the code and try again."
              : "Unable to authorize the device.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="Verify device">
      <p>
        {principal?.email ?? session.user_id} · {session.org_id}
      </p>
      {result ? (
        <p role="status">
          Device {result.user_code} {result.status}.
        </p>
      ) : (
        <>
          <p>
            Approve only if you requested this code on your own device. Approval grants access to your Cloud
            session.
          </p>
          <label className="block">
            Device code
            <input
              className={input + " font-mono"}
              disabled={busy}
              value={raw}
              onChange={(e) => setRaw(e.target.value)}
            />
          </label>
          <output className="block font-mono text-xl tracking-widest">{code}</output>
          <div className="flex gap-2">
            <button className={primary} disabled={busy || !code} onClick={() => decide("approve")}>
              Approve
            </button>
            <button className={button} disabled={busy || !code} onClick={() => decide("deny")}>
              Deny
            </button>
          </div>
          {error && <Alert>{error}</Alert>}
        </>
      )}
    </Card>
  );
}
