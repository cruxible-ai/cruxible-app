import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ApiError } from "@/api/data-source";
import { consumeLogin, sanitizeReturnPath, useCloud } from "@/cloud/CloudAuthContext";
import { CloudLoginScreen } from "./CloudLoginScreen";
import { Card } from "./ui";

export function CloudCallbackScreen() {
  const { provider } = useParams();
  const [params] = useSearchParams();
  const auth = useCloud();
  const navigate = useNavigate();
  const started = useRef(false);
  const [failure, setFailure] = useState<{ message: string; returnTo: string }>();
  useEffect(() => {
    // Callback codes and pending state are single-use, including under Strict Mode.
    if (started.current) return;
    started.current = true;
    async function exchange() {
      let returnTo = "/";
      try {
        const code = params.get("code");
        const state = params.get("state");
        window.history.replaceState(null, "", window.location.pathname);
        const pending = consumeLogin();
        returnTo = sanitizeReturnPath(pending?.returnTo);
        if (
          !pending ||
          !code ||
          !state ||
          params.has("error") ||
          pending.provider !== provider ||
          (provider !== "github" && provider !== "google") ||
          state !== pending.state ||
          pending.redirectUri !== window.location.origin + "/auth/callback/" + provider
        )
          throw new Error("Invalid OAuth callback.");
        auth.accept(
          await auth.client.callback(provider, {
            code,
            state,
            redirect_uri: pending.redirectUri,
            ...(pending.inviteCode && { invite_code: pending.inviteCode }),
          }),
        );
        navigate(returnTo, { replace: true });
      } catch (error) {
        setFailure({
          returnTo,
          message:
            error instanceof ApiError && error.errorCode === "human_signup_not_allowed"
              ? "Sign-up requires an invitation. Enter your invite code and start sign-in again."
              : "Sign-in failed or expired. Please try again.",
        });
      }
    }
    void exchange();
  }, [auth, navigate, params, provider]);
  return failure ? <CloudLoginScreen {...failure} /> : <Card title="Signing in">Completing sign-in...</Card>;
}
