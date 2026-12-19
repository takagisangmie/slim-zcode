import type { GlobalOptions, RunContext } from "@zcode/shared-types";
import type { RunDependencies } from "./cli-types.js";

export async function runLoginCommand(
  ctx: RunContext,
  _options: GlobalOptions,
  _deps: RunDependencies,
  _noBrowser: boolean,
  _args: readonly string[] = [],
): Promise<number> {
  ctx.stdout.write(
    [
      "slim-zcode uses direct API keys instead of commercial SaaS login.",
      "Set ANTHROPIC_API_KEY, OPENAI_API_KEY, or ZCODE_API_KEY (with --provider / --base-url / --model).",
    ].join("\n") + "\n",
  );
  return 0;
}

export async function runLogoutCommand(
  ctx: RunContext,
  _options: GlobalOptions,
  _deps: RunDependencies,
): Promise<number> {
  ctx.stdout.write("No SaaS account session is stored in slim-zcode.\n");
  return 0;
}
