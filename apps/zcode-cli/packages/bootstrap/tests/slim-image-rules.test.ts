import { fileURLToPath } from "node:url";
import { ProviderConfigMap, type ProviderConfigSnapshot } from "@zcode/provider";
import { NodeZCodeBuiltinProviderConfigSource } from "@zcode/provider-node";
import { afterAll, beforeAll, expect, it } from "vitest";
import { applyDirectProviderConfigOverlay } from "../src/app/direct-provider-config.js";

const source = new NodeZCodeBuiltinProviderConfigSource({
  bundledFilePath: fileURLToPath(new URL("../../../../../config/provider/zcode-builtin.json", import.meta.url)),
  watch: false,
});
let snapshot: ProviderConfigSnapshot;
beforeAll(async () => {
  snapshot = {
    zcodeBuiltinModelRules: (await source.read()).models,
    personalProviders: ProviderConfigMap.empty(),
  } as ProviderConfigSnapshot;
});
afterAll(() => source.dispose());

function resolve(modelId: string, override?: string) {
  return applyDirectProviderConfigOverlay(snapshot, { ZCODE_SUPPORTS_IMAGE: override })
    .zcodeBuiltinModelRules.resolve({ modelId, providerId: "anthropic" }).properties.inputFormat;
}

it.each(["deepseek", "DeepSeek/deepseek-v4.1-flash", "deepseek-chat", "deepseek-reasoner",
  "nested/org/DEEPSEEK-R1", "deepseek-coder", "deepseek-v3"])("projects %s as text", (model) => {
  expect(resolve(model)).toMatchObject({
    supportsText: true, supportsImage: false, supportsVideo: false, supportsAudio: false, supportsPdf: false,
  });
});
it.each(["deepseek-vl2", "deepseek/deepseek-vl2", "gpt-5.4", "claude-sonnet-4-6", "stealth/text-only-probe"])(
  "leaves %s image capable", (model) => expect(resolve(model).supportsImage).toBe(true),
);
it.each(["true", "1", " YES "])("forces vision with %s", (v) => {
  expect(resolve("deepseek-chat", v)).toMatchObject({ supportsImage: true, supportsPdf: false });
});
it.each(["false", "0", "No"])("disables images with %s", (v) => {
  expect(resolve("gpt-5.4", v)).toMatchObject({ supportsImage: false, supportsText: true });
});
it.each(["maybe", ""])("rejects invalid override %s", (v) => {
  expect(() => resolve("gpt-5.4", v)).toThrow(/ZCODE_SUPPORTS_IMAGE/);
});
