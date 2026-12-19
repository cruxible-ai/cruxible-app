import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { normalizeCloudUrl, type AppConfig } from "@/config";
import { createCloudClient } from "./client";
import type { CloudCallbackPrincipal, HumanSession, LoginCallbackResponse, OAuthProvider } from "./types";

export function sanitizeReturnPath(raw?: string | null): string {
  if (!raw || !raw.startsWith("/") || /[\\\x00-\x1f\x7f]/.test(raw)) return "/";
  try {
    const path = decodeURIComponent(raw.split(/[?#]/, 1)[0]!);
    if (
      path.startsWith("//") ||
      path.includes("\\") ||
      /^\/auth\/callback(?:\/|$)/i.test(new URL(path, window.location.origin).pathname)
    )
      return "/";
    return raw;
  } catch {
    return "/";
  }
}

const pendingKey = "cruxible.cloud.oauth_pending";
interface PendingLogin {
  provider: OAuthProvider;
  state: string;
  redirectUri: string;
  returnTo: string;
  inviteCode?: string;
}
export function consumeLogin(): PendingLogin | null {
  try {
    const raw = sessionStorage.getItem(pendingKey);
    sessionStorage.removeItem(pendingKey);
    const login = raw ? JSON.parse(raw) : null;
    if (
      !login ||
      (login.provider !== "github" && login.provider !== "google") ||
      typeof login.state !== "string" ||
      typeof login.redirectUri !== "string" ||
      typeof login.returnTo !== "string" ||
      (login.inviteCode !== undefined && typeof login.inviteCode !== "string")
    ) return null;
    return login;
  } catch {
    return null;
  }
}

interface AuthState {
  session: HumanSession | null;
  principal?: CloudCallbackPrincipal;
  status: "loading" | "unauthenticated" | "cookie_only" | "authenticated";
}
interface CloudAuth extends AuthState {
  enabled: true;
  baseUrl: string;
  client: ReturnType<typeof createCloudClient>;
  getToken: () => string | null;
  rejected: (code: string | null) => void;
  login: (provider: OAuthProvider, returnTo: string, inviteCode?: string) => Promise<void>;
  accept: (result: LoginCallbackResponse) => void;
  logout: () => Promise<void>;
}
const disabled = { enabled: false } as const;
const Context = createContext<CloudAuth | typeof disabled>(disabled);
export const useCloudAuth = () => useContext(Context);
export function useCloud() {
  const auth = useCloudAuth();
  if (!auth.enabled) throw new Error("Cloud is not configured.");
  return auth;
}
export function useCloudSession() {
  const auth = useCloud();
  if (!auth.session) throw new Error("Sign in to continue.");
  return { ...auth, session: auth.session };
}

export function CloudAuthProvider({
  config,
  children,
  redirect = (url) => window.location.assign(url),
}: {
  config: AppConfig;
  children: ReactNode;
  redirect?: (url: string) => void;
}) {
  const cache = useQueryClient();
  const token = useRef<string | null>(null);
  const [state, setState] = useState<AuthState>({ session: null, status: "loading" });
  const baseUrl = normalizeCloudUrl(config.cloudControlPlaneUrl) ?? "";
  const getToken = useCallback(() => token.current, []);
  const rejected = useCallback(
    (code: string | null) => {
      token.current = null;
      cache.clear();
      setState((prev) =>
        code === "human_session_header_required" && prev.session
          ? { ...prev, status: "cookie_only" }
          : { session: null, status: "unauthenticated" },
      );
    },
    [cache],
  );
  const client = useMemo(() => createCloudClient(baseUrl, getToken, rejected), [baseUrl, getToken, rejected]);
  useEffect(() => {
    if (!baseUrl) return;
    let active = true;
    // A bootstrap 401 is expected. Ignore obsolete Strict Mode reads.
    createCloudClient(baseUrl, getToken)
      .session()
      .then(
        ({ session }) => {
          if (active) setState({ session, status: "cookie_only" });
        },
        () => {
          if (active) setState({ session: null, status: "unauthenticated" });
        },
      );
    return () => {
      active = false;
    };
  }, [baseUrl, getToken]);
  if (!baseUrl) return <Context.Provider value={disabled}>{children}</Context.Provider>;
  const auth: CloudAuth = {
    ...state,
    enabled: true,
    baseUrl,
    client,
    getToken,
    rejected,
    async login(provider, returnTo, inviteCode) {
      const redirectUri = window.location.origin + "/auth/callback/" + provider;
      const { authorization_url, state } = await client.login(provider, redirectUri);
      const { protocol } = new URL(authorization_url);
      if (protocol !== "https:" && protocol !== "http:") throw new Error("Invalid sign-in URL.");
      const pending: PendingLogin = {
        provider,
        state,
        redirectUri,
        returnTo: sanitizeReturnPath(returnTo),
        ...(inviteCode && { inviteCode }),
      };
      sessionStorage.setItem(pendingKey, JSON.stringify(pending));
      redirect(authorization_url);
    },
    accept({ session, principal, session_token }) {
      if (!session_token) throw new Error("Missing Cloud session.");
      cache.clear();
      token.current = session_token;
      setState({ session, principal, status: "authenticated" });
    },
    async logout() {
      await client.logout();
      rejected(null);
    },
  };
  return (
    <Context.Provider value={auth}>
      {state.status === "loading" ? (
        <div className="p-8 text-zinc-400">Checking Cloud session...</div>
      ) : (
        children
      )}
    </Context.Provider>
  );
}
