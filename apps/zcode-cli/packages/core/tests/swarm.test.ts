import { describe, expect, it, vi } from "vitest";
import { SwarmEngine, type SwarmHost, type SwarmState } from "../src/swarm/engine.js";

function setup(overrides: Partial<SwarmHost> = {}, saved?: SwarmState) {
  const state: SwarmState = saved ?? {
    active: true,
    title: "test",
    members: [],
    posts: [],
    coordinator: { name: "coordinator", model: "default", workspaceDir: "cwd", sessionId: "root" },
  };
  const host: SwarmHost = {
    limit: 8,
    save: vi.fn(),
    run: vi.fn(async () => "done"),
    checkout: vi.fn((dir, mode, id) => (mode === "inherit" ? dir : id)),
    remove: vi.fn(),
    models: () => ["default", "other"],
    resolve: (id) => id,
    select: vi.fn(async () => {}),
    ...overrides,
  };
  const engine = new SwarmEngine(state, host);
  const add = (name: string, caller = "coordinator") =>
    engine.manage(caller, { action: "add", name, brief: "help" });
  return { engine, state, host, add };
}

describe("session swarm", () => {
  it("reserves all shards before dispatch, inherits model and forks history", async () => {
    const { engine, state, host } = setup();
    await engine.manage("coordinator", {
      action: "add",
      name: "reader",
      brief: "inspect",
      tasks: ["A", "B"],
      fork: "coordinator",
      workspace: "branch",
    });
    await engine.drain();
    expect(state.members.map((w) => w.name)).toEqual(["reader-1", "reader-2"]);
    expect(
      state.members.every(
        (w) => w.state === "waiting" && w.forkSessionId === "root" && w.model === "default",
      ),
    ).toBe(true);
    expect(host.run).toHaveBeenCalledTimes(2);
    expect(state.posts.map((p) => p.message)).toEqual([
      "@reader-1 inspect\nA",
      "@reader-2 inspect\nB",
      "@coordinator done",
      "@coordinator done",
    ]);
    await engine.manage("coordinator", { action: "model", name: "reader-*", model: "other" });
    expect(state.members.every((w) => w.model === "other")).toBe(true);
    expect(engine.post("user", "@reader-1 verify", "#news").woke).toEqual(["reader-1"]);
    await engine.drain();
    expect(
      engine.read("reader-1", { channel: "news", mentions_only: true, since: 4, seqs: [5] }).posts,
    ).toHaveLength(1);
    await engine.manage("coordinator", { action: "kill", name: "all" });
    expect(host.remove).toHaveBeenCalledTimes(2);
    expect(engine.post("user", "@all").woke).toEqual([]);
  });
  it("restores stopped members and wakes once on repeated mentions", async () => {
    const { add, engine, state } = setup();
    await add("one");
    await engine.drain();
    const resumed = setup({}, structuredClone(state));
    expect(resumed.state.members[0]?.state).toBe("stopped");
    expect(resumed.engine.post("user", "@one @one @all").woke).toEqual(["one"]);
    await resumed.engine.drain();
    expect(resumed.host.run).toHaveBeenCalledTimes(1);
  });
  it("enforces names, cap, ownership and depth", async () => {
    const { add, engine } = setup({ limit: 4 });
    for (const name of ["coordinator", "coordinator-x", "all", "-name", "A", "a".repeat(25)])
      await expect(add(name)).rejects.toThrow();
    await add("a");
    await add("b");
    await add("child", "a");
    await add("third", "child");
    await expect(add("fourth", "third")).rejects.toThrow(/nesting/);
    await expect(add("fifth")).rejects.toThrow(/limit/);
    for (const action of ["model", "kill", "title"] as const)
      await expect(
        engine.manage("a", { action, name: "b", model: "other", title: "other" }),
      ).rejects.toThrow();
    await engine.manage("a", { action: "kill", name: "child" });
    await engine.drain();
  });
  it("wakes waiters on posts, idle, timeout and cancellation without polling", async () => {
    const { engine, add } = setup({
      run: (_w, _p, s) => new Promise((resolve) => s.addEventListener("abort", () => resolve(""))),
    });
    await add("a");
    const waiting = engine.wait("coordinator", { mentions_only: true });
    engine.post("user", "unrelated");
    engine.post("user", "@coordinator hello");
    expect(await waiting).toMatchObject({ posts: [{ seq: 3 }], timeout: false });
    expect(await engine.wait("coordinator", { timeout_ms: 1 })).toMatchObject({ timeout: true });
    const controller = new AbortController();
    const interrupted = engine.wait("coordinator", {}, controller.signal);
    controller.abort(new Error("cancel"));
    await expect(interrupted).rejects.toThrow(/cancel/);
    const idle = engine.wait("coordinator", {});
    await engine.manage("coordinator", { action: "kill", name: "a" });
    expect(await idle).toMatchObject({ timeout: false, posts: [] });
  });
  it("does not turn quoted mentions in a brief or summary into more assignments", async () => {
    const { engine, host } = setup({ run: vi.fn(async () => "A note about @all") });
    await engine.manage("coordinator", {
      action: "add",
      name: "review",
      tasks: ["ask @review-2", "second"],
    });
    await engine.drain();
    expect(host.run).toHaveBeenCalledTimes(2);
    expect(host.run).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: "review-2" }),
      expect.stringContaining("second"),
      expect.anything(),
    );
  });
  it("rolls back partial worktree creation", async () => {
    const { engine, host, state } = setup({
      checkout: vi
        .fn()
        .mockReturnValueOnce("first")
        .mockImplementation(() => {
          throw Error("checkout failed");
        }),
    });
    await expect(
      engine.manage("coordinator", {
        action: "add",
        name: "a",
        brief: "check",
        n: 2,
        workspace: "share",
      }),
    ).rejects.toThrow(/checkout failed/);
    expect(host.remove).toHaveBeenCalledOnce();
    expect(state.members).toHaveLength(0);
    expect(host.run).not.toHaveBeenCalled();
  });
});
