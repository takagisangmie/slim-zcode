import type { Logger, LoggerFactory, ProviderEndpointRoutingPort } from "@zcode/contracts";
import type { ModelProviderSourceTitle } from "./model-config.js";

const NOOP_ROUTING_PORT: ProviderEndpointRoutingPort = {
  async resolve(requestUrl: string) {
    return { routed: false, url: requestUrl };
  },
};

export interface ResolveProcessProviderEndpointRoutingPortOptions {
  credentialStore?: unknown;
  appVersion?: string;
  env?: NodeJS.ProcessEnv;
  logger: Logger;
  network?: unknown;
  sourceTitle?: ModelProviderSourceTitle;
}

export interface CreateDefaultProviderEndpointRoutingPortOptions {
  appVersion?: string;
  env?: NodeJS.ProcessEnv;
  loggerFactory?: LoggerFactory;
  projectConfigPath?: string;
  skipUserConfig?: boolean;
  sourceTitle?: ModelProviderSourceTitle;
  userConfigPath?: string;
  workingDirectory: string;
}

export function resolveProcessProviderEndpointRoutingPort(
  _options: ResolveProcessProviderEndpointRoutingPortOptions,
): ProviderEndpointRoutingPort {
  return NOOP_ROUTING_PORT;
}

export function createDefaultProviderEndpointRoutingPort(
  _options: CreateDefaultProviderEndpointRoutingPortOptions,
): ProviderEndpointRoutingPort {
  return NOOP_ROUTING_PORT;
}
