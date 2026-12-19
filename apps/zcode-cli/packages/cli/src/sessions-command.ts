import { formatJson } from "@zcode/core";
import type { GlobalOptions, RunContext } from "@zcode/shared-types";
import { loadBootstrapModule } from "./bootstrap-loader.js";
import type { RunDependencies } from "./cli-types.js";

export async function runSessionsCommand(
  ctx: RunContext,
  options: GlobalOptions,
  deps: RunDependencies,
  args: readonly string[] = [],
): Promise<number> {
  const subcommand = args[0] ?? "list";
  if (subcommand !== "list") {
    ctx.stderr.write(`Unknown sessions subcommand: ${subcommand}. Usage: slim-zcode sessions [list] [--json]\n`);
    return 1;
  }

  try {
    const env = deps.env ?? process.env;
    const workingDirectory = (deps.cwd ?? process.cwd)();
    const listSessions = deps.listSessions ?? (await loadBootstrapModule()).listZCodeSessions;
    const sessions = await listSessions({
      directory: workingDirectory,
      env,
      limit: 50,
    });

    if (options.json) {
      ctx.stdout.write(
        formatJson(
          sessions.map((session) => ({
            id: session.id,
            directory: session.directory,
            title: session.title,
            parentID: session.parentID ?? null,
            createdAt: session.time.created,
            updatedAt: session.time.updated,
          })),
        ),
      );
      return 0;
    }

    if (sessions.length === 0) {
      ctx.stdout.write(`No sessions found for ${workingDirectory}\n`);
      return 0;
    }

    for (const session of sessions) {
      const updated = new Date(session.time.updated).toISOString();
      const title = session.title.replace(/[\r\n]+/g, " ").trim() || "(untitled)";
      ctx.stdout.write(`${session.id}\t${updated}\t${title}\n`);
    }
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.stderr.write(`Error: ${message}\n`);
    if (options.verbose && error instanceof Error && error.stack) {
      ctx.stderr.write(`${error.stack}\n`);
    }
    return 1;
  }
}
