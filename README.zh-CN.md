# slim-zcode

基于 Apache-2.0 协议的 **ZCode** TypeScript 单体仓库裁剪而成的独立 **Node.js 24 Single Executable Application (SEA)** 命令行工具（保留 `apps/zcode-cli` 与核心 `@zcode/*` 运行时包）。

## 相对于原版 ZCode 的裁剪与改造

- **零遥测、零静默外连**：移除 `@zcode/telemetry`、OTLP trace/metrics 导出、设备 MID 采集、`x-zcode-*` / `HTTP-Referer` 追踪头、远端 CDN 模型配置同步，以及 `zcode.z.ai` 网关劫持。
- **零商业账号登录墙**：移除 OAuth 浏览器登录、Coding Plan 权益墙与商业内容合规套话；支持直接通过 API Key 连接 Anthropic、OpenAI 与 Responses 兼容端点。
- **移除桌面 / Web / Electron / Chromium 膨胀**：剔除 desktop、web、server、Playwright/Browser-Use、桌面 CUA 代理、Electron Office 侧栏查看器（`office-runtime`）、Z.ai 云端插件（`image-search`、`zcode-site`）与原生 `@napi-rs/keyring`。
- **完整保留并恢复本地 CLI / TUI / 多代理与插件能力**：
  - 交互式 OpenTUI 终端（`tui`）、`-p`/`--print` 无头模式、`v4`/`app-server` NDJSON 协议、MCP（stdio/HTTP/SSE 客户端与资源）、7 类 Hook 事件（`hooks trust`）、检查点回溯（`/rewind`、`/fork`）、`/compact`、`/goal`、`/mode`、`/model`、`/effort`、`/resume`、`/skill`、`/workflow`、`/dwf`、`/expert`。
  - **多代理协同 / Teamwork**：`Agent` / `Task`、`SendMessage`、`RespondToCoordinator`、跨会话协同工具（`ListSessions`、`ReadSession`、`CreateSession`、`ForkSession`、`SendToSession`、`WaitSessions`、`InterruptSession`、`RenameSession`），以及动态工作流编排（`--workflow-mode onDemand|alwaysOn`、`CreateWorkflow`..`FillWorkflowHole` 与内置 `dynamic-workflows` 技能包）。
  - **内置本地技能与官方插件**：内置 `bundled-skills`（`dynamic-workflows`）及 9 个纯本地非 SaaS 官方插件（`zcode-guide`、`skill-creator`、`plugin-creator`、`restore-legacy-sessions`、`design`、`visualize`、`superpowers`、`android-emulator`、`ios-simulator`）。
  - **内置原生搜索工具链**：从 SEA 资产解包经校验的 `ripgrep`（`rg`）与 `ugrep`（POSIX 含 `bfs`）并注入子进程 `PATH`（`ZCODE_RG_BINARY`、`ZCODE_UGREP_BINARY`、`ZCODE_BFS_BINARY`），在受限 `PATH` 下的 Git Bash 与 Windows `cmd.exe` 中均可直接搜索。
- **高额度默认参数**：
  - 默认上下文窗口：**`500000`** tokens（`--context-window` / `-context-window` / `ZCODE_CONTEXT_WINDOW`）
  - 默认最大输出 tokens：**`131072`**（128 KiB）（`--max-tokens` / `-max-tokens` / `ZCODE_MAX_TOKENS`）
  - 默认不限制最大 turn 数（不再有 64 turn 硬上限，可通过 `--max-turns` / `-max-turns` 按需设置）
- **完整保留原版工程安全性与稳定性机制**：
  - `stream-retry-boundary.ts` + `runner-retry.ts` SSE `unexpected EOF` / 502 流式重试
  - `turn-loop.ts` 自动 microcompact + autocompact 上下文压缩
  - Anthropic `cache_control` ephemeral 断点缓存
  - 工具大输出头尾（head + tail）预览，完整输出隔离溢写到工作区外（`~/.zcode/` 或 `os.tmpdir()`），不污染项目 `git status`
  - `Edit` 工具严格保留 CRLF/LF 与无末尾换行（no-EOF-newline）
  - 权限模式（`--permission-mode dont-ask` 同时覆盖 TUI 与 `-p` 无头模式）、Windows 文件路径权限规则兼容（`/` 与 `\` 及盘符大小写归一化）、子进程环境变量净化与日志敏感字段脱敏

## 快速上手

```bash
# Anthropic 直连
export ANTHROPIC_API_KEY="sk-ant-..."
export ANTHROPIC_BASE_URL="https://api.anthropic.com"
export ANTHROPIC_MODEL="claude-sonnet-4-20250514"

./bin/slim-zcode.exe --version
./bin/slim-zcode.exe -p "分析当前仓库结构"

# OpenAI / Responses 协议
./bin/slim-zcode.exe -provider openai -base-url http://127.0.0.1:8080/v1 -api-key test -m gpt-4o -p "hello"
./bin/slim-zcode.exe -provider responses -base-url http://127.0.0.1:8080/v1 -api-key test -m o3 -p "hello"
```

## CLI 参数（同时兼容单横线 `-` 与双横线 `--`）

| 参数 | 说明 | 默认值 |
| --- | --- | --- |
| `-p`, `--print`, `--prompt <text>` | 无头执行单条提示词（支持传值、位置参数或 stdin） | — |
| `-provider`, `--provider <type>` | 协议类型：`anthropic`、`openai` 或 `responses` | 自动 / `anthropic` |
| `-m`, `--model <id>` | 覆盖模型 ID | `ANTHROPIC_MODEL` / `ZCODE_MODEL` |
| `-base-url`, `--base-url <url>` | 覆盖 Base URL | `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL` |
| `-api-key`, `--api-key <key>` | 覆盖 API Key | `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` |
| `-mode`, `--permission-mode <mode>` | `bypass`\|`default`\|`plan`\|`accept-edits`\|`dont-ask`（或 `yolo`\|`build`\|`plan`\|`edit`\|`guarded`） | `-p` 默认 `bypass` (`yolo`) |
| `-context-window`, `--context-window <n>` | 上下文窗口大小 | `500000` (`ZCODE_CONTEXT_WINDOW`) |
| `-max-tokens`, `--max-tokens <n>` | 最大输出 token 数 | `131072` (`ZCODE_MAX_TOKENS`) |
| `-max-turns`, `--max-turns <n>` | 可选最大 turn 数限制 | 不限制 |
| `-output-format`, `--output-format <fmt>` | `text`、`json` 或 `stream-json` | `text` |
| `-c`, `--continue` | 恢复当前工作区最近一次会话 | — |
| `--resume <sessionId\|last>` | 按会话 ID 或 `last` 恢复会话 | — |
| `--workflow-mode <mode>` | 动态工作流模式（`disabled`、`onDemand`、`alwaysOn`） | `disabled` |
| `--force-mcs` | 强制开启 Anthropic 对话中段 system 投影 | 关闭 |
| `sessions` | 列出当前工作区持久化会话 | — |
| `v4` / `app-server` | 启动 ZCode Protocol NDJSON stdio 服务 | — |
| `hooks` | 检查或授权工作区 hooks（`hooks trust status\|review\|grant\|revoke`） | — |
| `skills` / `plugins` / `commands` | 检查或管理技能、内置/本地插件与自定义命令 | — |
| `-v`, `--version` | 输出 `slim-zcode 4.2.0-slim.7` | — |

## Windows 控制台

直接运行 `slim-zcode` 即可，无需先执行 `chcp`。交互界面和单次命令会将所连接的 Windows 控制台临时切换为 UTF-8，正常退出时恢复原始代码页和控制台模式。为兼容 ConPTY，交互界面默认使用主屏幕，可能清空当前可见区域。输入 `/sessions` 可选择已有会话，输入 `/exit` 或连按两次 Ctrl+C 可退出。

## 从源码构建（Node.js 24 + pnpm）

Windows x64 SEA 构建还需要 x64 C 编译器，可用开发者 PowerShell 中的 MSVC 或 MinGW-w64 GCC。在默认代码页为 936 且装有 Git 和 Python 3.11 以上版本的 Windows 上，可用 `python -B scripts/verify-windows-console.py bin/slim-zcode.exe` 在隔离的 ConPTY 中连接本地模拟 Anthropic SSE 服务，验证交互流程。

```bash
pnpm install
pnpm run typecheck
pnpm run build
pnpm --filter @zcode/cli exec node scripts/build-sea.mjs --target win-x64 --out ../../../../bin/slim-zcode.exe
```

## 开源许可

本仓库第一方代码遵循 Apache License, Version 2.0，详见 [LICENSE](LICENSE)、[NOTICE](NOTICE) 与 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
