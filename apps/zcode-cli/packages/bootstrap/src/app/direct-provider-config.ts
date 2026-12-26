import {
  ApiKeyAccessConfig,
  ModelConfig,
  ModelConfigRules,
  ProviderApiConfig,
  ProviderConfig,
  type ModelSelection,
  type ProviderApiType,
  type ProviderConfigSnapshot,
} from "@zcode/provider";

export const DEFAULT_SLIM_CONTEXT_WINDOW = 500_000;
export const DEFAULT_SLIM_MAX_OUTPUT_TOKENS = 131_072;

export type DirectProviderKind = "anthropic" | "openai" | "responses";

export interface DirectProviderConfig {
  readonly providerId: DirectProviderKind;
  readonly apiType: ProviderApiType;
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly modelId: string;
  readonly hasExplicitSelection: boolean;
}

export interface DirectRuntimeLimits {
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly maxTurns?: number;
  readonly contextWindowExplicit: boolean;
  readonly maxOutputTokensExplicit: boolean;
}

export function normalizeDirectProviderKind(
  value: string | undefined,
): DirectProviderKind | undefined {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === "anthropic" || normalized === "anthropic-messages") return "anthropic";
  if (normalized === "openai" || normalized === "openai-chat-completions") return "openai";
  if (normalized === "responses" || normalized === "openai-responses") return "responses";
  throw new Error(
    `Unsupported --provider value: ${value}. Supported providers: anthropic, openai, responses.`,
  );
}

export function parsePositiveIntEnv(
  raw: string | undefined,
  label: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${label} must be a positive integer (received: ${raw}).`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive integer (received: ${raw}).`);
  }
  return parsed;
}

export function resolveDirectRuntimeLimits(
  env: Readonly<Record<string, string | undefined>>,
): DirectRuntimeLimits {
  const explicitContextWindow = parsePositiveIntEnv(
    env.ZCODE_CONTEXT_WINDOW,
    "ZCODE_CONTEXT_WINDOW",
  );
  const explicitMaxOutputTokens = parsePositiveIntEnv(env.ZCODE_MAX_TOKENS, "ZCODE_MAX_TOKENS");
  const maxTurns = parsePositiveIntEnv(env.ZCODE_MAX_TURNS, "ZCODE_MAX_TURNS");
  return {
    contextWindow: explicitContextWindow ?? DEFAULT_SLIM_CONTEXT_WINDOW,
    maxOutputTokens: explicitMaxOutputTokens ?? DEFAULT_SLIM_MAX_OUTPUT_TOKENS,
    ...(maxTurns !== undefined ? { maxTurns } : {}),
    contextWindowExplicit: explicitContextWindow !== undefined,
    maxOutputTokensExplicit: explicitMaxOutputTokens !== undefined,
  };
}

export function resolveDirectProviderConfig(
  env: Readonly<Record<string, string | undefined>>,
): DirectProviderConfig | undefined {
  const explicitProvider = normalizeDirectProviderKind(env.ZCODE_PROVIDER);
  const zcodeKey = nonEmpty(env.ZCODE_API_KEY);
  const zcodeBaseUrl = nonEmpty(env.ZCODE_BASE_URL);
  const zcodeModel = nonEmpty(env.ZCODE_MODEL);
  const anthropicKey = nonEmpty(env.ANTHROPIC_API_KEY);
  const anthropicBaseUrl = nonEmpty(env.ANTHROPIC_BASE_URL);
  const anthropicModel = nonEmpty(env.ANTHROPIC_MODEL);
  const openaiKey = nonEmpty(env.OPENAI_API_KEY);
  const openaiBaseUrl = nonEmpty(env.OPENAI_BASE_URL);
  const openaiModel = nonEmpty(env.OPENAI_MODEL);

  let providerId = explicitProvider;
  if (!providerId) {
    if (anthropicKey || anthropicBaseUrl || anthropicModel) {
      providerId = "anthropic";
    } else if (openaiKey || openaiBaseUrl || openaiModel) {
      providerId = "openai";
    } else if (zcodeKey || zcodeBaseUrl || zcodeModel) {
      providerId = "openai";
    }
  }

  if (!providerId) return undefined;

  switch (providerId) {
    case "anthropic": {
      const apiKey = zcodeKey ?? anthropicKey;
      const baseUrl = zcodeBaseUrl ?? anthropicBaseUrl ?? "https://api.anthropic.com/v1";
      const modelId = zcodeModel ?? anthropicModel ?? "claude-sonnet-4-5";
      return {
        providerId: "anthropic",
        apiType: "anthropic-messages",
        baseUrl,
        ...(apiKey ? { apiKey } : {}),
        modelId,
        hasExplicitSelection: Boolean(
          explicitProvider || zcodeKey || zcodeBaseUrl || zcodeModel || anthropicKey || anthropicBaseUrl || anthropicModel,
        ),
      };
    }
    case "openai": {
      const apiKey = zcodeKey ?? openaiKey;
      const baseUrl = zcodeBaseUrl ?? openaiBaseUrl ?? "https://api.openai.com/v1";
      const modelId = zcodeModel ?? openaiModel ?? "gpt-4.1";
      return {
        providerId: "openai",
        apiType: "openai-chat-completions",
        baseUrl,
        ...(apiKey ? { apiKey } : {}),
        modelId,
        hasExplicitSelection: Boolean(
          explicitProvider || zcodeKey || zcodeBaseUrl || zcodeModel || openaiKey || openaiBaseUrl || openaiModel,
        ),
      };
    }
    case "responses": {
      const apiKey = zcodeKey ?? openaiKey;
      const baseUrl = zcodeBaseUrl ?? openaiBaseUrl ?? "https://api.openai.com/v1";
      const modelId = zcodeModel ?? openaiModel ?? "gpt-5.4";
      return {
        providerId: "responses",
        apiType: "openai-responses",
        baseUrl,
        ...(apiKey ? { apiKey } : {}),
        modelId,
        hasExplicitSelection: Boolean(
          explicitProvider || zcodeKey || zcodeBaseUrl || zcodeModel || openaiKey || openaiBaseUrl || openaiModel,
        ),
      };
    }
  }
}

function parseImageOverride(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (["true", "1", "yes"].includes(normalized)) return true;
  if (["false", "0", "no"].includes(normalized)) return false;
  throw new Error("ZCODE_SUPPORTS_IMAGE must be true/1/yes or false/0/no.");
}

export function applyDirectProviderConfigOverlay(
  snapshot: ProviderConfigSnapshot,
  env: Readonly<Record<string, string | undefined>>,
): ProviderConfigSnapshot {
  const direct = resolveDirectProviderConfig(env);
  const limits = resolveDirectRuntimeLimits(env);
  const supportsImage = parseImageOverride(env.ZCODE_SUPPORTS_IMAGE);

  let personalProviders = snapshot.personalProviders;
  if (direct) {
    const existing = personalProviders.get(direct.providerId);
    const existingBuiltinIds = existing?.builtinModelIds ?? [];
    const builtinModelIds = existingBuiltinIds.includes(direct.modelId)
      ? existingBuiltinIds
      : [direct.modelId, ...existingBuiltinIds];
    const directConfig = new ProviderConfig({
      group: "standard-personal",
      logo: {
        type: "builtin",
        key: direct.providerId === "anthropic" ? "anthropic" : "openai",
      },
      visibility: "visible",
      access: new ApiKeyAccessConfig({
        type: "api-key",
        ...(direct.apiKey ? { apiKey: direct.apiKey } : {}),
      }),
      api: new ProviderApiConfig({
        type: direct.apiType,
        baseUrl: direct.baseUrl,
      }),
      builtinModelIds: [...new Set([...builtinModelIds,
        ...(env.ZCODE_SWARM_MODELS ?? "").split(",").map(id => id.trim()).filter(Boolean)])],
    });
    const hasTemplate = snapshot.zcodeBuiltinProviderTemplates?.has(direct.providerId) ?? false;
    personalProviders = personalProviders.setRule({
      providerId: direct.providerId,
      ...(hasTemplate ? { templateId: direct.providerId } : {}),
      providerName:
        direct.providerId === "anthropic"
          ? "Anthropic"
          : direct.providerId === "responses"
            ? "OpenAI (Responses)"
            : "OpenAI",
      enabled: true,
      config: existing ? existing.overlay(directConfig) : directConfig,
    });
  }

  let zcodeBuiltinModelRules = snapshot.zcodeBuiltinModelRules;
  if (limits.contextWindowExplicit || limits.maxOutputTokensExplicit || supportsImage !== undefined) {
    const extraRules = [
      ...zcodeBuiltinModelRules.rules(),
      {
        type: "model" as const,
        modelMatch: ".*",
        config: ModelConfig.fromData({
          properties: {
            ...(limits.contextWindowExplicit ? { contextWindow: limits.contextWindow } : {}),
            ...(supportsImage !== undefined ? { inputFormat: { supportsImage } } : {}),
          },
          ...(limits.maxOutputTokensExplicit
            ? { optionSpecs: { maxOutputTokens: { max: limits.maxOutputTokens } } }
            : {}),
        }),
      },
    ];
    zcodeBuiltinModelRules = new ModelConfigRules(extraRules);
  }

  if (personalProviders === snapshot.personalProviders && zcodeBuiltinModelRules === snapshot.zcodeBuiltinModelRules) {
    return snapshot;
  }

  return Object.freeze({
    ...snapshot,
    revision: JSON.stringify([snapshot.revision, direct?.providerId, direct?.modelId, limits.contextWindow, limits.maxOutputTokens, supportsImage]),
    personalProviders,
    zcodeBuiltinModelRules,
  });
}

export function resolveDirectDefaultModelSelection(
  env: Readonly<Record<string, string | undefined>>,
): ModelSelection | undefined {
  const direct = resolveDirectProviderConfig(env);
  if (!direct?.hasExplicitSelection) return undefined;
  return {
    providerId: direct.providerId,
    modelId: direct.modelId,
    options: {
      reasoningLevel: "disabled",
    },
  };
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}
