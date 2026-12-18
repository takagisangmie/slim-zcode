# slim-zcode

[简体中文](README.zh-CN.md) · MIT · Go 1.24+ · **4.2.0-slim.1**

A standalone terminal coding agent with workspace sessions, parallel readers, editable approvals, three direct model protocols and a small JSONL interface. This independent implementation uses original instructions and MIT-licensed Go components from slim-cdx. There is no bundled commercial runtime, account service, telemetry collector, marketplace, update checker or remote configuration client.

## Start a session

Run the executable in the directory that should be the workspace. Keep keys out of command history. The login prompt reads a key without echo on supported terminals. The following example uses a user-selected OpenAI-compatible gateway.

```sh
slim-zcode --version
slim-zcode auth login --provider openai --base-url https://gateway.example/v1 --model deepseek/deepseek-v4.1-flash
slim-zcode auth status
slim-zcode -p 'Explain the entry points and cite paths'
slim-zcode -c --mode plan
slim-zcode resume --last
slim-zcode sessions list
slim-zcode fork
slim-zcode --resume SESSION_ID --output-format json -p 'Summarize the work'
slim-zcode auth logout
```

Replace the example URL and model with an endpoint and model you use. Add `--global` to auth operations for the user-wide store. Workspace credentials take precedence. Login files live under `ZCODE_HOME` (default `~/.slim-zcode`), outside the project by default. Windows creates a protected user-only file DACL. Unix writes 0600 files in 0700 application directories. Credentials, transcripts and undo data are private files in plaintext. Logout removes the selected credential file. It cannot clear variables in the parent shell.

| `--provider` | Request path | Key and endpoint |
|---|---|---|
| `openai` | `/v1/chat/completions` | `OPENAI_API_KEY`, `OPENAI_BASE_URL` |
| `anthropic` | `/v1/messages` | `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` |
| `responses` | `/v1/responses` | `OPENAI_API_KEY`, `OPENAI_BASE_URL` |

Use `ZCODE_PROVIDER`, `ZCODE_BASE_URL`, `ZCODE_MODEL` and `ZCODE_API_KEY` for a gateway. Supply a base URL for generic keys. With only a provider-specific key, the matching provider API is used. Base URLs may include `/v1` or the entire request path. CLI flags override environment settings. A saved key bound to a URL is withheld if the URL changes. Explicitly select the model for third-party endpoints.

`-p` / `--print` runs one turn, reading stdin when no prompt is supplied. Output formats are `text`, `json` and `stream-json` (JSONL events ending in `result`). The default output budget is 32,768 tokens. Set `--max-tokens` or `ZCODE_MAX_TOKENS` to change it. Each model request has a 600-second timeout. A turn permits two output-length continuations. HTTP 400 terminates after the first request.

## Work locally

- Use Tab for slash commands or paths, ↑/↓ for prompt history and bracketed paste for multiline input. Attach text or images with `@"中文 路径.txt" @diagram.png`. Image payloads are omitted from saved history.
- `/help`, `/cmd`, `/status`, `/mode`, `/plan`, `/model`, `/history`, `/branches`, `/fork`, `/mcp`, `/skills`, `/clear`, `/compact`, `/export [new-file]`, `/rewind N`, `/exit` and `sessions list` are local. Unknown slash commands stay local. Start a literal slash prompt with `//`.
- `--continue` and `resume --last` restore the model and planning state for the current workspace. An explicit `--model` or `--mode` overrides them. Session approvals expire at process exit. Bypass resets to default on restore.
- `/plan` toggles planning. `/rewind N` reverses the last N successful Write/Edit operations one at a time, checking each current file digest first. It stops at conflicts. Shell, hook and external changes have no automatic undo. Forking starts a new undo history.
- The first turn snapshots the CLI guidance, `--append-system-prompt` and AGENTS.md files from `~/.zcode` and the nearest Git root down to the working directory. Outside Git only the working directory and home instructions apply. Later changes generate SHA-256-based notices in the user message. `/compact` keeps short excerpts from the latest 12 text messages and rebuilds the snapshot on the next turn. `/clear` resets context without deleting file history. Anthropic requests mark the static system, last tool and last user/result block for ephemeral caching.

## Permissions and extensions

`default` asks for changes. `plan` blocks workspace modifications until you leave it. `accept-edits` allows file edits. `dont-ask` declines operations requiring approval. `bypass` allows actions subject to explicit config rules. Answer `y` once, `s` for the same tool and arguments in this session, `e` to revise JSON and review again, or `n` to decline. Noninteractive requests cannot answer prompts.

Use a trusted `--config file.json`, `ZCODE_CONFIG` or `$ZCODE_HOME/config.json`. A minimal configuration follows.

```json
{
  "permissions": {"Write": "ask", "Edit": "allow", "Bash": "deny", "call_mcp_tool": "ask"},
  "allow_private": false,
  "hooks": {"PreToolUse": [], "PostToolUse": [], "Stop": []},
  "mcpServers": {}
}
```

Each hook is a shell command receiving JSON on stdin. A nonzero pre-hook blocks dispatch. MCP entries use `{"command":"program","args":[],"env":{}}` or `{"url":"https://example.org/mcp","headers":{}}`. The bridge initializes the server, sends the initialized notification and carries session headers. A disconnected read may reconnect once. Ambiguous tool calls are never automatically replayed.

| Capability | Tools |
|---|---|
| Workspace | Read, Write, Edit, Bash, Glob, Grep, WebFetch |
| Planning | TodoRead, TodoWrite, EnterPlanMode, ExitPlanMode, AskUserQuestion |
| Delegation and discovery | Agent (Explore, general-purpose, fork), Skill, ToolSearch, DeferredToolCall |
| State and scheduling | ListSessions, ReadSession, CronCreate, CronList, CronDelete |
| MCP | WaitForMcpServers, list_mcp_tools, call_mcp_tool, list_resources, read_resource |

Up to ten independent reads can overlap. Mutations form a barrier. Repeated identical calls warn on the third attempt, block on the fourth and stop the turn on the sixth. Skills use `.agents/skills/<name>/SKILL.md` or `.zcode/skills/<name>/SKILL.md` in home or workspace. `slim-zcode cron run` runs the latest session's numeric five-field schedules in the foreground, in local time. Use `--resume ID` to select another session. Keep a single writer per session. Stopping the process stops scheduling.

**Trust boundary.** Native file tools check workspace paths and reject links. Subprocesses drop secret-like environment variables. Output redaction covers registered values. WebFetch checks redirects and DNS results and blocks non-public addresses unless `allow_private` is enabled. The CLI has no content classifier. Shell commands, configured hooks and MCP programs run with your OS privileges and can access files and networks outside the workspace. Inspect commands and trust the project, config and endpoint before allowing execution. Model prompts, attachments and tool results are sent to the selected provider. WebFetch and configured external tools can make their own requests.

## JSONL interface

Run `slim-zcode app-server --stdio` or `slim-zcode zcode-protocol-v4`. Send one JSON object per line.

```jsonl
{"id":"s","method":"subscribe"}
{"id":"1","method":"prompt","params":{"text":"List the entry points"}}
{"id":"2","method":"prompt","retryOf":"1"}
```

An `ack` precedes a `snapshot` or `result`. Accepted IDs and outcomes persist in the session. Retry returns the cached result or an unknown-outcome error for an interrupted request. The supported subset also exposes `session/list`, `session/resume`, `session/fork` and `model/list`. This is a local single-session protocol subset.

## Build and verify

```sh
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o slim-zcode ./cmd/slim-zcode
go vet ./...
go test -count=1 ./...
```

Windows standalone packaging uses PowerShell 7.

```powershell
./scripts/fetch-rg.ps1
./scripts/build-standalone.ps1
./scripts/verify.ps1
```

The fetch step checks SHA-256 for the archive and rg.exe. Packaging appends the verified payload, length, digest and magic to `bin/slim-zcode.exe`. Runtime verifies cached extraction. Unix uses system ripgrep when available. `ZCODE_DISABLE_EMBEDDED_RG=1` forces pure Go search on all systems. Search needs no download. Bash uses pwsh, Windows PowerShell or cmd on Windows and bash or sh elsewhere. External programs requested by a command or MCP config must be installed separately.

The verifier builds and tests Windows with regular and system-only PATH, vets all targets and cross-compiles Unix tests and binaries under `.build/`. CI runs native tests on Windows, Linux and macOS. Tags matching `v*` produce Linux and macOS amd64/arm64, Windows amd64 and `SHA256SUMS.txt`. See [license](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).

