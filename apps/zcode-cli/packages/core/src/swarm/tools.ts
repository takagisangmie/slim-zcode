import { z } from "zod";
import type { AgentRuntime } from "../runtime/agent-runtime.js";
import type { ToolEntry } from "../tool/types.js";
import type { SwarmEngine } from "./engine.js";

const roles = new WeakMap<object, string>();
export function swarmRole(runtime: object) {
  return roles.get(runtime);
}

const schemas = {
  swarm: z.object({
    action: z.enum(["add", "status", "models", "model", "kill", "title"]),
    name: z.string().optional(),
    brief: z.string().optional(),
    tasks: z.array(z.string()).optional(),
    n: z.number().int().positive().optional(),
    workspace: z
      .enum(["inherit", "share", "branch"])
      .describe(
        "Default inherit uses the caller directory for analysis, reads and non-Git projects. For isolated Git edits from HEAD use share (detached) or branch (new branch). Without HEAD, share falls back to inherit with a warning and branch fails.",
      )
      .optional(),
    model: z.string().optional(),
    fork: z.string().optional(),
    title: z.string().optional(),
  }),
  post_message: z.object({ channel: z.string().optional(), message: z.string().min(1) }),
  read_board: z.object({
    channel: z.string().optional(),
    since: z.number().int().nonnegative().optional(),
    seqs: z.array(z.number().int()).optional(),
    mentions_only: z.boolean().optional(),
    limit: z.number().int().positive().max(500).optional(),
  }),
  swarm_wait: z.object({
    since: z.number().int().nonnegative().optional(),
    mentions_only: z.boolean().optional(),
    timeout_ms: z.number().int().min(0).max(300000).optional(),
  }),
};
const descriptions = {
  swarm:
    "Manage the swarm. add requires a lowercase name and brief or tasks (one shard per task). fork copies member history. Default to inherit for read-only work, analysis and all non-Git directories. Use share or branch only for isolated edits in a Git checkout with HEAD. model and kill accept a name, prefix-* or all. Kill discards isolated uncommitted changes.",
  post_message: "Post publicly to #main or a named channel. @name and @all wake idle workers.",
  read_board:
    "Read public swarm posts after a sequence, optionally filtering by channel, mentions or sequence IDs.",
  swarm_wait:
    "Sleep until new posts after since (default current sequence), other workers idle, or timeout (default 60000 ms).",
};

export function installSwarm(runtime: AgentRuntime, engine: SwarmEngine, caller: string) {
  if (roles.has(runtime)) return;
  const worker = engine.state.members.find((w) => w.name === caller);
  roles.set(
    runtime,
    worker
      ? "You are swarm worker " +
          caller +
          ". Work on your assigned brief and report findings via post_message to @" +
          worker.parentName +
          ". You may manage only yourself and your own helpers. Use read_board for shared context and swarm_wait instead of polling."
      : "You are the swarm coordinator. Decompose the goal, add named workers with swarm, coordinate with post_message and read_board, use swarm_wait instead of polling, then synthesize the verified results for the user.",
  );
  for (const name of Object.keys(schemas) as Array<keyof typeof schemas>) {
    const schema = schemas[name];
    const description = descriptions[name];
    const readOnly = name === "read_board" || name === "swarm_wait";
    const sideEffectScope = readOnly ? "none" : "session";
    const timeoutMs = 310000;
    const entry: ToolEntry = {
      capability: description,
      metadata: {
        name,
        description,
        readOnly,
        destructive: false,
        concurrentSafe: false,
        timeoutMs,
        maxOutputBytes: 100000,
        sideEffectScope,
        riskLevel: "low",
        needsApproval: false,
      },
      inputSchema: z.toJSONSchema(schema, { target: "draft-7" }),
      outputSchema: { type: "object", additionalProperties: true },
      resultBudget: {
        maxInlineBytes: 100000,
        maxModelBytes: 100000,
        strategy: "truncate",
        preview: { maxBytes: 100000, direction: "head" },
      },
      runtimeInputSchema: schema,
      handler: async (input, ctx) => {
        switch (name) {
          case "swarm":
            return engine.manage(caller, schemas.swarm.parse(input));
          case "post_message": {
            const { message, channel } = schemas.post_message.parse(input);
            return engine.post(caller, message, channel);
          }
          case "read_board":
            return engine.read(caller, schemas.read_board.parse(input));
          case "swarm_wait":
            return engine.wait(caller, schemas.swarm_wait.parse(input), ctx.abortSignal);
        }
      },
      permission: {
        permission: name,
        reason: description,
        riskLevel: "low",
        sideEffectScope,
        needsApproval: false,
        patternSources: ["toolName"],
        alwaysAllowPatternSources: ["toolName"],
        denyPriority: "beforeAsk",
      },
      timeout: { defaultMs: timeoutMs, maxMs: timeoutMs, allowCallOverride: false },
      cancellation: {
        supported: true,
        cleanup: "none",
        userVisibleMessage: "Swarm operation cancelled",
      },
      trace: {
        required: true,
        propagateToAdapters: false,
        recordInput: "summary",
        recordOutput: "summary",
      },
    };
    runtime.getToolRegistry().register(entry);
  }
  runtime.invalidateToolCache();
}
