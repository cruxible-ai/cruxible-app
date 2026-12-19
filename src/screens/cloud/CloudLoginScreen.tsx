import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { sanitizeReturnPath, useCloud } from "@/cloud/CloudAuthContext";
import type { OAuthProvider } from "@/cloud/types";
import { Alert, button, Card, input } from "./ui";

export function CloudLoginScreen({ returnTo, message }: { returnTo?: string; message?: string }) {
  const [params] = useSearchParams();
  const auth = useCloud();
  const [invite, setInvite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function login(provider: OAuthProvider) {
    setBusy(true);
    try {
      await auth.login(provider, sanitizeReturnPath(returnTo ?? params.get("next")), invite.trim());
    } catch {
      setBusy(false);
      setError("Could not start sign-in. Check your connection and allow session storage, then try again.");
    }
  }
  return (
    <Card title="Sign in to Cruxible Cloud">
      {message && <Alert>{message}</Alert>}
      {auth.status === "cookie_only" && <p>Sign in again to restore your write session.</p>}
      <label className="block">
        Invite code (optional)
        <input
          type="password"
          autoComplete="off"
          className={input}
          placeholder="inv_..."
          value={invite}
          onChange={(e) => setInvite(e.target.value)}
        />
      </label>
      <div className="grid gap-2">
        {(["github", "google"] as const).map((provider) => (
          <button key={provider} className={button} disabled={busy} onClick={() => login(provider)}>
            Continue with {provider === "github" ? "GitHub" : "Google"}
          </button>
        ))}
      </div>
      {error && <Alert>{error}</Alert>}
    </Card>
  );
}
