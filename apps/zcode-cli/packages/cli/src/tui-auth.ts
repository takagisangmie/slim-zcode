import type { RunDependencies } from "./cli-types.js";
import type {
  CommandCenterApiKeyOptions,
  CommandCenterBigmodelLoginOptions,
  CommandCenterLoginOptions,
} from "./command-center/types.js";

export async function loginForTui(
  _deps: RunDependencies,
  _options?: CommandCenterLoginOptions,
): Promise<never> {
  throw new Error(
    "Commercial SaaS OAuth login is disabled in slim-zcode. Set ANTHROPIC_API_KEY, OPENAI_API_KEY, or ZCODE_API_KEY.",
  );
}

export async function loginBigmodelForTui(
  _deps: RunDependencies,
  _options?: CommandCenterBigmodelLoginOptions,
): Promise<never> {
  throw new Error(
    "Commercial SaaS OAuth login is disabled in slim-zcode. Set ANTHROPIC_API_KEY, OPENAI_API_KEY, or ZCODE_API_KEY.",
  );
}

export async function configureApiKeyForTui(
  _deps: RunDependencies,
  _options: CommandCenterApiKeyOptions,
): Promise<never> {
  throw new Error(
    "Set ANTHROPIC_API_KEY, OPENAI_API_KEY, or ZCODE_API_KEY and --provider / --base-url / --model.",
  );
}

export async function logoutForTui(_deps: RunDependencies) {
  return { credentialsPath: "" };
}
