# slim-zcode

A trimmed, standalone **Node.js 24 Single Executable Application (SEA)** build of the Apache-2.0 **ZCode** TypeScript CLI/TUI (`apps/zcode-cli` + core `@zcode/*` packages).

## What changed vs. upstream ZCode

- **Zero telemetry & zero phone-home**: `@zcode/telemetry`, OTLP trace/metric exporters, device MID collection, `x-zcode-*` / `HTTP-Referer` tracking headers, remote CDN provider catalog sync, and `zcode.z.ai` endpoint hijacking are stripped at build/runtime.
- **No commercial SaaS login walls**: OAuth browser login / subscription flows and commercial moderation boilerplate are removed. Bring your own API key for Anthropic, OpenAI, or OpenAI Responses endpoints.
- **No Electron / web / desktop / Chromium bloat**: Desktop, web UI, server, Playwright/Browser-Use runtime, and native `@napi-rs/keyring` dependencies are dropped.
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
  - Permission modes, subprocess env sanitization, and log secret redaction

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
| `-base-url`, `--base-url <url>` | Provider base URL override | `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL` |
| `-api-key`, `--api-key <key>` | Direct API key override | `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` |
| `-mode`, `--permission-mode <mode>` | `bypass`\|`default`\|`plan`\|`accept-edits`\|`dont-ask` (or `yolo`\|`build`\|`plan`\|`edit`\|`guarded`) | `bypass` (`yolo`) for `-p` |
| `-context-window`, `--context-window <n>` | Context window token budget | `500000` (`ZCODE_CONTEXT_WINDOW`) |
| `-max-tokens`, `--max-tokens <n>` | Max output tokens per request | `131072` (`ZCODE_MAX_TOKENS`) |
| `-max-turns`, `--max-turns <n>` | Optional turn limit | unbounded |
| `-output-format`, `--output-format <fmt>` | `text`, `json`, or `stream-json` | `text` |
| `-c`, `--continue` | Resume latest workspace session | — |
| `--resume <sessionId\|last>` | Resume a specific session or `last` | — |
| `sessions` | List persisted sessions | — |
| `v4` / `app-server` | Start JSON-RPC stdio server | — |
| `-v`, `--version` | Print `slim-zcode 4.2.0-slim.2` | — |

## Building from Source (Node.js 24 + pnpm)

```bash
pnpm install
pnpm run typecheck
pnpm run build
pnpm --filter @zcode/cli exec node scripts/build-sea.mjs --target win-x64 --out ./bin/slim-zcode.exe
```

## License

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE), [NOTICE](NOTICE), and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
