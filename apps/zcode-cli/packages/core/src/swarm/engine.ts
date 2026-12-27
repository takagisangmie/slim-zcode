import { randomUUID } from "node:crypto";

export type WorkspaceMode = "inherit" | "share" | "branch";
export interface SwarmWorker {
  name: string;
  sessionId: string;
  parentName: string;
  depth: number;
  model: string;
  workspaceMode: WorkspaceMode;
  workspaceDir: string;
  state: "working" | "waiting" | "stopped" | "killed";
  forkSessionId?: string;
}
export interface BoardPost {
  seq: number;
  channel: string;
  from: string;
  message: string;
  mentions: string[];
  timestamp: number;
}
export interface SwarmState {
  active: boolean;
  title: string;
  coordinator: { name: "coordinator"; sessionId: string; workspaceDir: string; model: string };
  members: SwarmWorker[];
  posts: BoardPost[];
}
export interface SwarmHost {
  save(state: SwarmState): void;
  run(worker: SwarmWorker, prompt: string, signal: AbortSignal): Promise<string>;
  hasGitHead(parentDir: string): boolean;
  checkout(parentDir: string, mode: Exclude<WorkspaceMode, "inherit">, id: string): string;
  remove(worker: SwarmWorker): void;
  models(): string[];
  currentModel?(): string;
  resolve(model: string): string;
  select(model: string): Promise<void>;
  limit: number;
}
export interface SwarmAction {
  action: "add" | "status" | "models" | "model" | "kill" | "title";
  name?: string;
  brief?: string;
  tasks?: string[];
  n?: number;
  workspace?: WorkspaceMode;
  model?: string;
  fork?: string;
  title?: string;
}
interface BoardFilter {
  since?: number;
  seqs?: number[];
  mentions_only?: boolean;
  channel?: string;
  limit?: number;
  timeout_ms?: number;
}

const coordinator = "coordinator";
function channelName(value = "main") {
  const name = value.replace(/^#/, "");
  if (!name || /\s/.test(name)) throw new Error("Expected a channel name");
  return "#" + name;
}
function validateName(name: string) {
  if (!/^[a-z0-9][a-z0-9_-]{0,23}$/.test(name) || /^(?:all|coordinator(?:-.*)?)$/.test(name))
    throw new Error("Invalid or reserved swarm name: " + name);
}

export class SwarmEngine {
  private jobs = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private listeners = new Set<() => void>();
  private closing = false;
  constructor(
    readonly state: SwarmState,
    private host: SwarmHost,
  ) {
    for (const worker of state.members) if (worker.state !== "killed") worker.state = "stopped";
  }

  private changed() {
    this.host.save(this.state);
    for (const notify of [...this.listeners]) notify();
  }

  private member(name: string) {
    if (name === coordinator) return this.state.coordinator;
    const found = this.state.members.find((w) => w.name === name && w.state !== "killed");
    if (!found) throw new Error("No live member: " + name);
    return found;
  }

  private add(caller: string, input: SwarmAction) {
    if (this.closing) throw new Error("Swarm is closing");
    const parent = this.member(caller);
    const depth = ("depth" in parent ? parent.depth : 0) + 1;
    if (depth > 3) throw new Error("Swarm nesting limit reached");
    const base = input.name ?? "";
    validateName(base);
    const count = input.tasks?.length ?? input.n ?? 1;
    const live = this.state.members.filter((w) => w.state !== "killed").length;
    if (!Number.isSafeInteger(count) || count < 1 || count + live > this.host.limit)
      throw new Error("Invalid shard count or swarm worker limit exceeded");
    const inherited =
      caller === coordinator ? this.host.currentModel?.() || parent.model : parent.model;
    const model = input.model ? this.host.resolve(input.model) : inherited;
    const forkSessionId = input.fork ? this.member(input.fork).sessionId : undefined;
    const plan = Array.from({ length: count }, (_, i) => {
      const name = count > 1 || input.tasks ? base + "-" + (i + 1) : base;
      validateName(name);
      if (this.state.members.some((w) => w.name === name))
        throw new Error("Name already used: " + name);
      const brief = [input.brief, input.tasks?.[i]].filter(Boolean).join("\n").trim();
      if (!brief) throw new Error("A worker brief or task is required");
      return { name, brief };
    });
    // Resolve once per batch. Both persisted ownership and cleanup must use the effective mode.
    let mode = input.workspace ?? "inherit";
    const warnings: string[] = [];
    if (mode !== "inherit" && !this.host.hasGitHead(parent.workspaceDir)) {
      if (mode === "branch") {
        throw new Error(
          'workspace="branch" requires a Git repository with HEAD at ' +
            parent.workspaceDir +
            '. Retry with workspace="inherit" (or omit workspace) to work directly in the current directory.',
        );
      }
      mode = "inherit";
      warnings.push(
        parent.workspaceDir +
          " is not a Git repository with HEAD. The swarm fell back from share to inherit. Edits affect the caller's files directly.",
      );
    }
    const workers: SwarmWorker[] = [];
    try {
      for (const { name } of plan) {
        const sessionId = "sess_" + randomUUID();
        workers.push({
          name,
          sessionId,
          parentName: caller,
          depth,
          model,
          workspaceMode: mode,
          workspaceDir:
            mode === "inherit"
              ? parent.workspaceDir
              : this.host.checkout(parent.workspaceDir, mode, sessionId),
          state: "stopped",
          forkSessionId,
        });
      }
    } catch (error) {
      for (const w of workers.reverse()) this.releaseWorkspace(w);
      throw error;
    }
    const title = input.title?.trim();
    if (caller === coordinator && this.state.title === "Swarm" && title) this.state.title = title;
    this.state.members.push(...workers);
    // Each assignment wakes only its owner, even if the brief references another shard.
    for (const { name, brief } of plan)
      this.publish(caller, "@" + name + " " + brief, "main", name);
    return { added: workers.map((w) => w.name), ...(warnings.length ? { warnings } : {}) };
  }

  private releaseWorkspace(worker: SwarmWorker) {
    if (worker.workspaceMode !== "inherit") this.host.remove(worker);
  }

  async manage(caller: string, input: SwarmAction) {
    this.member(caller);
    switch (input.action) {
      case "status":
        return this.status();
      case "models":
        return { models: this.host.models() };
      case "add":
        return this.add(caller, input);
      case "title":
        if (caller !== coordinator || !input.title?.trim())
          throw new Error("Coordinator and title required");
        this.state.title = input.title.trim();
        this.changed();
        return this.status();
    }
    const target = input.name ?? caller;
    if (target === coordinator) {
      if (caller !== coordinator || input.action !== "model" || !input.model)
        throw new Error("Cannot manage coordinator");
      const model = this.host.resolve(input.model);
      await this.host.select(model);
      this.state.coordinator.model = model;
      this.changed();
      return this.status();
    }
    const workers = this.state.members.filter(
      (w) =>
        w.state !== "killed" &&
        (caller === coordinator || w.name === caller || w.parentName === caller) &&
        (target === "all" ||
          w.name === target ||
          (target.endsWith("-*") && w.name.startsWith(target.slice(0, -1)))),
    );
    if (!workers.length) throw new Error("No matching owned worker: " + target);
    if (input.action === "model" && input.model) {
      const model = this.host.resolve(input.model);
      for (const w of workers) w.model = model;
    } else if (input.action === "kill") {
      // An inherited workspace cannot outlive the isolated checkout it shares.
      for (const w of workers) {
        if (
          w.workspaceMode !== "inherit" &&
          this.state.members.some(
            (other) =>
              other.state !== "killed" &&
              other.workspaceDir === w.workspaceDir &&
              !workers.includes(other),
          )
        )
          throw new Error("Kill helpers sharing this worktree first");
      }
      for (const w of workers) {
        w.state = "killed";
        this.jobs.get(w.name)?.controller.abort();
      }
      this.changed();
      for (const w of workers) {
        const job = this.jobs.get(w.name);
        if (job && w.name === caller) continue; // self cancellation unwinds through the job's finally
        await job?.done;
        if (!job) this.releaseWorkspace(w);
      }
    } else throw new Error("Expected model id or valid action");
    this.changed();
    return this.status();
  }

  status() {
    const { active, title, coordinator, members, posts } = this.state;
    coordinator.model = this.host.currentModel?.() || coordinator.model;
    return { active, title, coordinator, members, latestSeq: posts.length };
  }

  post(from: string, message: string, channel?: string) {
    return this.publish(from, message, channel);
  }

  private publish(from: string, message: string, channel?: string, recipient?: string) {
    if (this.closing) throw new Error("Swarm is closing");
    if (from !== "user") this.member(from);
    if (!message.trim()) throw new Error("Empty board post");
    const mentions = [
      ...new Set(
        Array.from(message.matchAll(/(?:^|[^\w@])@([a-z0-9][a-z0-9_-]*)/gi), (match) =>
          match[1]!.toLowerCase(),
        ),
      ),
    ];
    const post = {
      seq: this.state.posts.length + 1,
      from,
      channel: channelName(channel),
      message,
      mentions,
      timestamp: Date.now(),
    };
    this.state.posts.push(post);
    const woke: string[] = [];
    for (const w of this.state.members) {
      if (
        w.name !== from &&
        (w.state === "waiting" || w.state === "stopped") &&
        (recipient ? w.name === recipient : mentions.includes(w.name) || mentions.includes("all"))
      ) {
        this.wake(w, post);
        woke.push(w.name);
      }
    }
    this.changed();
    return { seq: post.seq, channel: post.channel, mentions, woke };
  }

  private wake(w: SwarmWorker, post: BoardPost) {
    const controller = new AbortController();
    w.state = "working";
    const prompt = "#" + post.seq + " [" + post.channel + "] " + post.from + ": " + post.message;
    const done = Promise.resolve().then(async () => {
      let summary = "";
      let failed = false;
      try {
        controller.signal.throwIfAborted();
        summary = await this.host.run(w, prompt, controller.signal);
      } catch (error) {
        failed = true;
        summary = "Stopped: " + (error instanceof Error ? error.message : String(error));
      } finally {
        this.jobs.delete(w.name);
        if (w.state === "killed") this.releaseWorkspace(w);
        else {
          w.state = this.closing || failed ? "stopped" : "waiting";
          const reported = this.state.posts
            .slice(post.seq)
            .some(
              (p) =>
                p.from === w.name &&
                (p.mentions.includes(w.parentName) || p.message.trim() === summary.trim()),
            );
          if (!this.closing && (failed || !reported)) {
            // Quoted @all in a summary must not start another round of work.
            this.publish(
              w.name,
              "@" + w.parentName + " " + (summary.trim() || "Done").slice(0, 1600),
              "main",
              w.parentName,
            );
          } else this.changed();
        }
      }
    });
    this.jobs.set(w.name, { controller, done });
    // Local TUI actions can finish before this background job.
    void done.catch(() => {});
  }

  read(caller: string, filter: BoardFilter = {}) {
    const channel = filter.channel && channelName(filter.channel);
    const posts = this.state.posts.filter(
      (p) =>
        p.seq > (filter.since ?? 0) &&
        (!channel || p.channel === channel) &&
        (!filter.seqs || filter.seqs.includes(p.seq)) &&
        (!filter.mentions_only || p.mentions.includes(caller) || p.mentions.includes("all")),
    );
    return { posts: posts.slice(0, filter.limit ?? 100), latestSeq: this.state.posts.length };
  }

  wait(caller: string, filter: BoardFilter, signal?: AbortSignal) {
    const query = { ...filter, since: filter.since ?? this.state.posts.length };
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.listeners.delete(check);
        signal?.removeEventListener("abort", abort);
      };
      const abort = () => {
        cleanup();
        reject(signal?.reason);
      };
      const check = (timeout = false) => {
        const board = this.read(caller, query);
        if (
          !timeout &&
          !board.posts.length &&
          this.state.members.some((w) => w.name !== caller && w.state === "working")
        )
          return;
        cleanup();
        resolve({ ...this.status(), ...board, timeout });
      };
      const timer = setTimeout(() => check(true), filter.timeout_ms ?? 60000);
      this.listeners.add(check);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      else check();
    });
  }

  async drain(signal?: AbortSignal) {
    const cancel = () => {
      for (const job of this.jobs.values()) job.controller.abort();
    };
    signal?.addEventListener("abort", cancel);
    try {
      while (this.jobs.size) {
        if (signal?.aborted) cancel();
        await Promise.all([...this.jobs.values()].map((job) => job.done));
      }
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }

  async close() {
    this.closing = true;
    for (const job of this.jobs.values()) job.controller.abort();
    await this.drain();
  }
}
