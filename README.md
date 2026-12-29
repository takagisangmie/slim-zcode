# slim-zcode

A trimmed, standalone **Node.js 24 Single Executable Application (SEA)** build of the Apache-2.0 **ZCode** TypeScript CLI/TUI (`apps/zcode-cli` + core `@zcode/*` packages).

## What changed vs. upstream ZCode

- **Zero telemetry & zero phone-home**: `@zcode/telemetry`, OTLP trace/metric exporters, device MID collection, `x-zcode-*` / `HTTP-Referer` tracking headers, remote CDN provider catalog sync, and `zcode.z.ai` endpoint hijacking are stripped at build/runtime.
- **No commercial SaaS login walls**: OAuth browser login / subscription flows and commercial moderation boilerplate are removed. Bring your own API key for Anthropic, OpenAI, or OpenAI Responses endpoints.
- **No Electron / web / desktop / Chromium bloat**: Desktop, web UI, server, Playwright/Browser-Use Chromium runtime, CUA desktop GUI broker, Electron Office panel (`office-runtime`), SaaS cloud plugins (`image-search`, `zcode-site`), and native `@napi-rs/keyring` are excluded.
- **Full local CLI / TUI / Multi-agent & Plugin parity preserved/restored**:
  - Interactive OpenTUI terminal (`tui`), headless `-p`/`--print`, `v4`/`app-server` NDJSON protocol, MCP stdio/HTTP/SSE client & resources, 7 workspace/plugin hook events (`hooks trust`), checkpoints (`/rewind`, `/fork`), `/compact`, `/goal`, `/mode`, `/model`, `/effort`, `/resume`, `/skill`, `/workflow`, `/dwf`, `/expert`.
  - **Multi-agent & Teamwork**: `Agent` / `Task`, `SendMessage`, `RespondToCoordinator`, cross-session control (`ListSessions`, `ReadSession`, `CreateSession`, `ForkSession`, `SendToSession`, `WaitSessions`, `InterruptSession`, `RenameSession`), and Dynamic Workflows (`--workflow-mode onDemand|alwaysOn`, `CreateWorkflow`..`FillWorkflowHole`) with bundled `dynamic-workflows` skill pack.
  - **Built-in local skills & plugins**: `bundled-skills` (`dynamic-workflows`), `zcode-guide`, `skill-creator`, `plugin-creator`, `restore-legacy-sessions`, `design`, `visualize`, `superpowers`, `android-emulator`, and `ios-simulator`.
  - **Bundled native search tools**: verified `ripgrep` (`rg`) + `ugrep` (+ `bfs` on POSIX) unpacked from SEA assets and added to subprocess `PATH` (`ZCODE_RG_BINARY`, `ZCODE_UGREP_BINARY`, `ZCODE_BFS_BINARY`), working on restricted `PATH` in both Git Bash and Windows `cmd.exe`.
- **Larger defaults**:
  - Default context window: **`500000`** tokens (`--context-window`, `-context-window`, `ZCODE_CONTEXT_WINDOW`)
  - Default max output tokens: **`131072`** (128 KiB) (`--max-tokens`, `-max-tokens`, `ZCODE_MAX_TOKENS`)
  - Unbounded turns by default (optional `--max-turns` / `-max-turns`)
- **Preserved engineering & safety mechanics**:
  - `stream-retry-boundary.ts` + `runner-retry.ts` SSE `unexpected EOF` / 502 stream retries
  - `turn-loop.ts` microcompact + autocompact
  - Anthropic ephemeral `cache_control` breakpoints
  - Head + tail tool output previews with isolated spill files outside the workspace (`~/.zcode/` or `os.tmpdir()`)
  - CRLF / LF and missing-EOF-newline preservation in `Edit`
  - Permission modes (`--permission-mode dont-ask` in both TUI & headless `-p`), Windows-normalized file-path permission rules (`/` vs `\` & drive-letter case), subprocess env sanitization, and log secret redaction

## Quick Start

```bash
# Anthropic direct API
export ANTHROPIC_API_KEY="sk-ant-..."
export ANTHROPIC_BASE_URL="https://api.anthropic.com"
export ANTHROPIC_MODEL="claude-sonnet-4-20250514"

./bin/slim-zcode.exe --version
./bin/slim-zcode.exe -p "Explain this repository layout"

# OpenAI / Responses protocol
./bin/slim-zcode.exe -provider openai -base-url http://127.0.0.1:8080/v1 -api-key test -m gpt-4o -p "hello"
./bin/slim-zcode.exe -provider responses -base-url http://127.0.0.1:8080/v1 -api-key test -m o3 -p "hello"
```

## CLI Flags (both `-flag` and `--flag` forms supported)

| Flag | Description | Default |
| --- | --- | --- |
| `-p`, `--print`, `--prompt <text>` | Headless prompt execution (flag value, positional arg, or stdin) | — |
| `-provider`, `--provider <type>` | `anthropic`, `openai`, or `responses` | auto / `anthropic` |
| `-m`, `--model <id>` | Model ID override | `ANTHROPIC_MODEL` / `ZCODE_MODEL` |
| Environment only | Override image input with `true`, `1`, `yes` or `false`, `0`, `no` | `ZCODE_SUPPORTS_IMAGE` |
| `-base-url`, `--base-url <url>` | Provider base URL override | `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL` |
| `-api-key`, `--api-key <key>` | Direct API key override | `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` |
| `-mode`, `--permission-mode <mode>` | `bypass`\|`default`\|`plan`\|`accept-edits`\|`dont-ask` (or `yolo`\|`build`\|`plan`\|`edit`\|`guarded`) | `bypass` (`yolo`) for `-p` |
| `-context-window`, `--context-window <n>` | Context window token budget | `500000` (`ZCODE_CONTEXT_WINDOW`) |
| `-max-tokens`, `--max-tokens <n>` | Max output tokens per request | `131072` (`ZCODE_MAX_TOKENS`) |
| `-max-turns`, `--max-turns <n>` | Optional turn limit | unbounded |
| `-output-format`, `--output-format <fmt>` | `text`, `json`, or `stream-json` | `text` |
| `-c`, `--continue` | Resume latest workspace session | — |
| `--resume <sessionId\|last>` | Resume a specific session or `last` | — |
| `--workflow-mode <mode>` | Dynamic workflows (`disabled`, `onDemand`, `alwaysOn`) | `disabled` |
| `--force-mcs` | Force mid-conversation system projection (Anthropic) | off |
| `sessions` | List persisted sessions | — |
| `v4` / `app-server` | Start ZCode Protocol NDJSON stdio server | — |
| `hooks` | Inspect or trust workspace hooks (`hooks trust status\|review\|grant\|revoke`) | — |
| `skills` / `plugins` / `commands` | Inspect/manage skills, official/local plugins, and custom slash commands | — |
| `-v`, `--version` | Print `slim-zcode 4.2.0-slim.16` | — |

## Conversation ID

Direct Anthropic Messages, OpenAI Chat Completions and OpenAI Responses requests send one conversation identifier, `x-session-id`. The provider can associate requests within that conversation, including tool calls, retries, compaction and `--resume`. A new conversation or `/clear` gets a new ID. For standalone SDK calls without a usable session ID, each model binding has its own random UUID. The wire value is limited to 1–256 printable ASCII characters. Device IDs, Anthropic user metadata and ZCode tracking headers remain disabled.

Run `node scripts/probe-session-id.mjs` against the Windows binary to check all three protocols with local HTTP mocks.

## Shared worker board

Start a team with `/swarm review the release and test the installer` in the TUI or pass the same command to `-p`. The coordinator can assign a shared brief with numbered tasks, fork a member's conversation, wait for findings, and combine results. Regular sessions do not advertise the four swarm tools.

- `/swarm` or `/swarm status` shows the roster. `/swarm title <title>` renames the board.
- `/swarm add reader <brief>` starts a worker in your directory. `/swarm post @reader <message>` wakes that worker. Use @all for all idle members. Posts and assignments are public within the team. `/swarm board [channel] [since]` reads posts after a sequence number.
- `/swarm model <name|prefix-*|all> <model>` changes the next model. Use coordinator for the leader. List extra direct-provider model IDs in ZCODE_SWARM_MODELS separated by commas. ZCODE_SWARM_MAX_WORKERS defaults to 8, with up to three worker levels.
- `/swarm kill <name|all>` cancels workers permanently. Kill removes isolated worktrees **including uncommitted changes**. Preserve wanted edits before killing. Commits on named branches remain.

Use the default **inherit** for reading, analysis and non-Git directories. Workers use the caller's files directly. For isolated edits, **share** creates a detached worktree and **branch** creates a new branch, both from committed HEAD. Outside a Git checkout or before the first commit, share returns a warning and runs in the caller's directory. Branch fails with instructions to retry using inherit. Killing an inherited worker leaves its directory in place.

The board lives under CLI state outside the checkout. Resume restores non-killed members as stopped. Mention them to continue. Print mode waits for dispatched workers before exiting.

## Browsing long conversations

The TUI initially mounts the last 20 messages, including after /resume. Scroll up at the top, use PageUp or Home, or click the banner to reveal 20 more while keeping your place. Once more than 60 are open, returning to the bottom, pressing End or sending a prompt restores the initial window.

Set ZCODE_TUI_VISIBLE_MESSAGES to the desired initial count (0 mounts all messages) and ZCODE_TUI_LOAD_BATCH to the positive number to reveal at a time. The reset threshold is the larger of 60 and three times the initial count.

Click a tool header to toggle details. Older completed tools start folded. Running, pending, failed and recent tools remain visible. The TUI keeps up to 24 lines or 8 KiB of output, displays up to eight preview lines, and keeps 16 KiB of each completed thought. These display limits leave stored history, model context and compaction unchanged.

## Following a long run

The status line shows the current tool or model activity, elapsed time, interrupt key and context usage. A count such as `(+2)` means two other tools are running. Click a thought to expand or collapse it. When the provider streams reasoning, the collapsed line shows the latest nonempty line while active and the first line once complete.

For multi-step work, the system prompt asks the model for brief progress updates in your language at phase changes or every few tool batches. Their frequency depends on the model.

## Image input

DeepSeek models except `deepseek-vl*` default to text-only input. Set `ZCODE_SUPPORTS_IMAGE=false` to prevent sending images to another text-only endpoint, including during resume and compaction. Other models may receive the original image on the first request. If the provider rejects that request as invalid (400/422), slim-zcode retries once with text placeholders. A successful fallback applies to the same provider, URL and model until exit. Stored attachments remain intact.

## Windows console

Windows copies selections directly as Unicode. If the clipboard is busy, the PowerShell fallback reads UTF-8 explicitly, including on CP936 systems. To check both paths without replacing the desktop clipboard, install workspace dependencies and run `python -B scripts/verify-windows-clipboard.py` on Windows.

Long Markdown reports keep their native tables and selection behavior. The Windows TUI skips offscreen blocks, and the x64 SEA removes redundant color and cursor instructions between adjacent wide characters. Run `python -B scripts/profile-windows-tui.py bin/slim-zcode.exe wheel zones check-zones` to compare Bash output with one and three 325-line Chinese reports.

In the transcript, a wheel notch moves three lines. Fast consecutive notches ramp up to six lines each. The Windows x64 executable reuses matching rows with terminal scroll regions and repaints changed cells, including the sidebar and scrollbar. Page Up and Page Down move one screen with one line of overlap. With an empty prompt, Home and End jump to the beginning and end of the transcript. With a draft they remain text editing keys.

To profile a long conversation, run `python -B scripts/profile-windows-tui.py bin/slim-zcode.exe wheel`. Some Windows 10 console hosts consume mouse reports. In that case set `ZCODE_QA_CONPTY_DLL` to the full path of a trusted Windows Terminal `conpty.dll` with its companion `OpenConsole.exe`. Only the test harness uses this setting.

On Windows the welcome logo stays still and mouse tracking covers clicks, drags and scrolling without requesting every pointer movement. Streaming text and reasoning updates are grouped for up to 33 ms. Tool and completion events flush any pending text. For a local performance comparison, install Python 3.11+ and `psutil`, then run `python -B scripts/profile-windows-tui.py bin/slim-zcode.exe` on a CP936 console with Git available.

Run `slim-zcode` directly. Interactive and one-shot commands temporarily use UTF-8 on an attached Windows console and restore the previous code pages and modes on normal exit. There is no need to run `chcp`. With `WT_SESSION` set, the TUI uses the alternate screen to keep Windows Terminal scrollback separate. Legacy consoles default to the main screen. Set `OTUI_USE_ALTERNATE_SCREEN=true` or `false` to override this choice. Use `/sessions` to select a saved session and `/exit` or double Ctrl+C to leave.

## Building from Source (Node.js 24 + pnpm)

Windows x64 SEA builds also require an x64 C compiler such as MSVC in a Developer PowerShell or MinGW-w64 GCC. On Windows with a default CP936 console, Git and Python 3.11+, run `python -B scripts/verify-windows-console.py bin/slim-zcode.exe` for an isolated ConPTY test with a local Anthropic SSE mock.

```bash
pnpm install
pnpm run typecheck
pnpm run build
pnpm --filter @zcode/cli exec node scripts/build-sea.mjs --target win-x64 --out ../../../../bin/slim-zcode.exe
```

## License

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE), [NOTICE](NOTICE), and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
