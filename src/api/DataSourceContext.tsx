import { useCloudAuth } from "@/cloud/CloudAuthContext";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { createApiClient, type ApiClient, type DataSourceConfig } from "./data-source";

const DataSourceContext = createContext<ApiClient | null>(null);

export function DataSourceProvider({
  config,
  client,
  children,
}: {
  config?: DataSourceConfig;
  /** Pre-built client (tests/fixtures); takes precedence over config. */
  client?: ApiClient;
  children: ReactNode;
}) {
  const cloud = useCloudAuth();
  const { enabled } = cloud;
  const baseUrl = enabled ? cloud.baseUrl : "";
  const getCloudSessionToken = enabled ? cloud.getToken : undefined;
  const onCloudSessionRejected = enabled ? cloud.rejected : undefined;
  const value = useMemo(
    () =>
      client ??
      createApiClient(
        enabled
          ? { baseUrl, credentials: "include", getCloudSessionToken, onCloudSessionRejected }
          : (config ?? { baseUrl: "" }),
      ),
    [client, config, enabled, baseUrl, getCloudSessionToken, onCloudSessionRejected],
  );
  return <DataSourceContext.Provider value={value}>{children}</DataSourceContext.Provider>;
}

export function useApiClient(): ApiClient {
  const client = useContext(DataSourceContext);
  if (!client) throw new Error("useApiClient must be used inside <DataSourceProvider>");
  return client;
}
