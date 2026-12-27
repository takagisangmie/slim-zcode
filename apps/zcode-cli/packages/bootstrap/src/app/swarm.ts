import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createChildTraceContext, type SessionId, type TraceContext } from "@zcode/contracts";
import { installSwarm, SwarmEngine, type SwarmState } from "@zcode/core";
import { completeAuxiliaryRegistryModelSelection } from "./provider-registry-selection.js";
import type { ModelSelection } from "@zcode/provider";
import {
  createScriptWorkflowAgentRuntime,
  type ScriptWorkflowAgentRuntimeDeps,
} from "./script-workflow-child-runtime.js";

export function createAppSwarm(
  deps: ScriptWorkflowAgentRuntimeDeps,
  cliRoot: string,
  traceContext: TraceContext,
  current: () => ModelSelection | undefined,
  select: (selection: ModelSelection) => Promise<void>,
) {
  const { sessionId, runtime, appOptions, sessionStore, workingDirectory } = deps;
  const root = join(cliRoot, "swarm", Buffer.from(sessionId).toString("base64url"));
  const path = join(root, "board.json");
  const idOf = (s?: ModelSelection) => (s ? s.providerId + "/" + s.modelId : "");
  const catalog = () =>
    appOptions.providerRegistry
      .getView()
      .providers.flatMap((p) =>
        p.models.map((m) => ({ providerId: p.providerId, modelId: m.modelId })),
      );
  function selection(model: string): ModelSelection {
    const active = current();
    if (active && idOf(active) === model) return active;
    const list = catalog();
    const found =
      list.find((s) => idOf(s) === model) ??
      list.find((s) => s.modelId === model && s.providerId === active?.providerId) ??
      list.find((s) => s.modelId === model);
    if (!found)
      throw new Error("Unknown swarm model: " + model + ". Configure ZCODE_SWARM_MODELS.");
    return completeAuxiliaryRegistryModelSelection(appOptions.providerRegistry, found);
  }
  function git(cwd: string, ...args: string[]) {
    execFileSync("git", ["-C", cwd, "worktree", ...args], { windowsHide: true, stdio: "pipe" });
  }
  let engine: SwarmEngine | undefined;
  function start(state: SwarmState) {
    const limit = Number(appOptions.env?.ZCODE_SWARM_MAX_WORKERS ?? 8);
    const swarm: SwarmEngine = new SwarmEngine(state, {
      limit: Number.isSafeInteger(limit) && limit > 0 ? limit : 8,
      save(snapshot) {
        mkdirSync(root, { recursive: true });
        writeFileSync(path + ".tmp", JSON.stringify(snapshot), { mode: 0o600 });
        renameSync(path + ".tmp", path);
        appOptions.onSwarmWorking?.(snapshot.members.filter((w) => w.state === "working").length);
      },
      hasGitHead(parent) {
        const probe = spawnSync(
          "git",
          [
            "-C",
            parent,
            "rev-parse",
            "--is-inside-work-tree",
            "--verify",
            "--quiet",
            "HEAD^{commit}",
          ],
          { windowsHide: true, encoding: "utf8", env: { ...process.env, LC_ALL: "C" } },
        );
        if (
          (probe.error && "code" in probe.error && probe.error.code === "ENOENT") ||
          probe.status === 1 ||
          probe.stderr?.includes("not a git repository")
        )
          return false;
        // Never silently downgrade isolation on an access error or unexpected Git failure.
        if (probe.error || probe.status !== 0)
          throw new Error(
            "Cannot check the Git workspace at " +
              parent +
              ": " +
              (probe.error?.message || probe.stderr?.trim() || "git rev-parse failed"),
          );
        return probe.stdout.split(/\s+/)[0] === "true";
      },
      checkout(parent, mode, id) {
        const dir = join(root, id);
        mkdirSync(root, { recursive: true });
        try {
          git(
            parent,
            "add",
            ...(mode === "share" ? ["--detach"] : ["-b", "swarm/" + id]),
            dir,
            "HEAD",
          );
        } catch (error) {
          throw new Error("Failed to create an isolated Git worktree. " + String(error));
        }
        return dir;
      },
      remove(worker) {
        if (worker.workspaceMode === "inherit") return;
        if (
          !/^sess_[a-f0-9-]+$/.test(worker.sessionId) ||
          worker.workspaceDir !== join(root, worker.sessionId)
        )
          throw new Error("Refusing to remove an unmanaged worktree");
        if (existsSync(worker.workspaceDir))
          git(workingDirectory, "remove", "--force", worker.workspaceDir);
      },
      models: () => catalog().map(idOf),
      currentModel: () => idOf(current()),
      resolve: (id) => idOf(selection(id)),
      select: async (id) => select(selection(id)),
      async run(w, prompt, signal) {
        const id = w.sessionId as SessionId;
        const trace = createChildTraceContext(traceContext, {
          sessionId: id,
          rootSessionId: sessionId,
        });
        const modelSelection = selection(w.model);
        const child = await createScriptWorkflowAgentRuntime({
          deps: { ...deps, workingDirectory: w.workspaceDir },
          childSessionId: id,
          traceContext: trace,
          request: { prompt, opts: { agentType: "swarm-" + w.name } },
          configOverrides: {
            mode: runtime.getMode(),
            modelSelection,
            toolAllowlist: deps.runtimeConfig.toolAllowlist,
          },
        });
        try {
          const existing = await sessionStore.getSession(id);
          if (!existing) {
            await child.ensureSessionPersistedForExternalActivity(prompt, { traceContext: trace });
            if (w.forkSessionId) await child.seedSwarmHistory(w.forkSessionId as SessionId, trace);
          }
          if (existing || w.forkSessionId) {
            await child.resumeFromStore({ traceContext: trace, modeOverride: runtime.getMode() });
            child.setSessionModelSelection(modelSelection);
          }
          installSwarm(child, swarm, w.name);
          signal.throwIfAborted();
          return (
            await child.executeTurn(prompt, undefined, {
              inputSource: "subagent",
              traceContext: trace,
              abortSignal: signal,
            })
          ).response;
        } finally {
          await child.close();
        }
      },
    });
    installSwarm(runtime, swarm, "coordinator");
    return swarm;
  }

  if (appOptions.resume && existsSync(path)) {
    const saved = JSON.parse(readFileSync(path, "utf8")) as SwarmState;
    if (saved.active && saved.coordinator.sessionId === sessionId) engine = start(saved);
  }

  return {
    async command(args: string) {
      const [action = "", ...words] = args.trim().split(/\s+/);
      const rest = args.slice(action.length).trim();
      const caller = "coordinator";
      if (!engine) {
        if (!action || action === "status" || action === "board")
          return { response: "Swarm inactive. /swarm <goal>" };
        if (action === "kill" || action === "model") throw new Error("Swarm inactive");
        await runtime.ensureSessionPersistedForExternalActivity(args, { traceContext });
        engine = start({
          active: true,
          title: "Swarm",
          members: [],
          posts: [],
          coordinator: {
            name: caller,
            sessionId,
            model: idOf(current()),
            workspaceDir: workingDirectory,
          },
        });
      }
      const swarm = engine;
      swarm.state.coordinator.model = idOf(current()) || swarm.state.coordinator.model;
      const [name = "", value] = words;
      switch (action) {
        case "":
        case "status":
          break;
        case "board": {
          const numeric = /^\d+$/.test(name);
          const since = Number(numeric ? name : (value ?? 0));
          const { posts } = swarm.read(caller, {
            channel: numeric ? undefined : name || undefined,
            since,
            limit: 500,
          });
          return {
            response:
              posts
                .map((p) => "#" + p.seq + " [" + p.channel + "] " + p.from + ": " + p.message)
                .join("\n") || "No posts",
          };
        }
        case "post":
          return { response: JSON.stringify(swarm.post("user", rest)) };
        case "add":
          await swarm.manage(caller, { action, name, brief: rest.slice(name.length).trim() });
          break;
        case "model":
          await swarm.manage(caller, { action, name, model: value });
          break;
        case "kill":
          await swarm.manage(caller, { action, name });
          break;
        case "title":
          await swarm.manage(caller, { action, title: rest });
          break;
        default:
          await swarm.manage(caller, { action: "title", title: args });
          return { goal: args };
      }
      const { title, coordinator, members, latestSeq } = swarm.status();
      return {
        response: [
          title + " · " + latestSeq + " posts",
          "name | state | model | workspace",
          "coordinator | active | " + coordinator.model + " | " + coordinator.workspaceDir,
          ...members.map((w) =>
            [w.name, w.state, w.model, w.workspaceMode + " " + w.workspaceDir].join(" | "),
          ),
        ].join("\n"),
      };
    },
    async drain(signal: AbortSignal) {
      await engine?.drain(signal);
    },
    async close() {
      await engine?.close();
    },
  };
}
