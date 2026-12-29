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
| 仅环境变量 | 覆盖图片输入能力，可设为 `true`、`1`、`yes` 或 `false`、`0`、`no` | `ZCODE_SUPPORTS_IMAGE` |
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
| `-v`, `--version` | 输出 `slim-zcode 4.2.0-slim.16` | — |

## 会话标识

直连 Anthropic Messages、OpenAI Chat Completions 和 OpenAI Responses 时，仅使用 `x-session-id` 作为会话标识。服务商可据此关联同一会话中的请求，包括工具调用、重试、上下文压缩和 `--resume` 恢复后的请求。新建会话或执行 `/clear` 会更换标识。独立调用 SDK 时，如未提供有效会话标识，每个模型绑定会使用各自的随机 UUID。请求头的值限定为 1 至 256 个可打印 ASCII 字符。设备标识、Anthropic 用户元数据和 ZCode 追踪头仍保持禁用。

在 Windows 上运行 `node scripts/probe-session-id.mjs`，可通过本地 HTTP 模拟服务验证三个协议的请求头。

## 多代理共享消息板

在交互界面输入 /swarm 检查发布内容并验证安装程序，或通过 -p 传入同一命令。协调者可分片派发任务、复制成员会话历史、等待汇报并汇总结果。普通会话不加载四个协作工具。

- /swarm 或 /swarm status 查看成员。/swarm title <标题> 重命名消息板。
- /swarm add reader <任务> 在当前目录启动成员。/swarm post @reader <消息> 唤醒指定成员，@all 唤醒全部空闲成员。任务和消息在团队内公开。/swarm board [频道] [序号] 查看该序号之后的消息。
- /swarm model <名字|前缀-*|all> <模型> 为下轮切换模型。协调者名称为 coordinator。直连时可用 ZCODE_SWARM_MODELS 配置逗号分隔的额外模型。ZCODE_SWARM_MAX_WORKERS 默认 8，最多嵌套三层。
- /swarm kill <名字|all> 永久终止成员。终止会**删除隔离工作树及未提交的修改**，请先保存需要的改动。命名分支上的提交保留。

只读、分析任务和非 Git 目录请使用默认的 **inherit**，成员直接使用调用者的文件。需要隔离修改时，**share** 创建分离 HEAD 的工作树，**branch** 创建新分支工作树，两者都从已提交的 HEAD 开始。在非 Git 目录或尚无首次提交的仓库里，share 会返回警告并回退到 inherit，修改直接作用于调用者的文件。branch 会提示改用 inherit 重试。终止继承目录的成员不会删除该目录。

消息板保存在仓库外的 CLI 状态目录中。恢复会话后，未终止的成员处于 stopped 状态，提及名字即可继续。打印模式等待已派发的成员结束才退出。

## 浏览长对话

TUI 初次显示和 /resume 恢复时默认挂载最近 20 条消息。上滑到顶、按 PageUp 或 Home，或点击顶部提示，每次多加载 20 条并保持阅读位置。加载超过 60 条后，滚动到底部、按 End 或发送新提示会恢复初始窗口。

ZCODE_TUI_VISIBLE_MESSAGES 设置初始条数，设为 0 可挂载全部消息。ZCODE_TUI_LOAD_BATCH 设置每批加载的正整数条数。自动收起阈值取 60 和初始条数三倍中的较大值。

点击工具标题可展开或收起详情。较早的已完成工具默认收起，正在执行、等待、出错及最近的工具默认展开。TUI 最多保留 24 行且不超过 8 KiB 的输出，展开时预览前 8 行。每段已完成思考最多保留 16 KiB。这些显示限制不影响持久化历史、模型上下文和压缩逻辑。

## 查看任务进度

状态栏显示当前工具或模型活动、本轮用时、中断按键和上下文用量。若看到 (+2)，表示还有两个工具同时运行。服务商返回思考内容时，折叠行在思考中显示最新非空行，完成后显示首个非空行。点击即可展开或收起全文。

多步骤任务开始新阶段或执行几批工具后，系统提示会要求模型用你的语言简短说明发现和下一步。实际更新频率取决于模型。

## 图片输入

除 `deepseek-vl*` 外，DeepSeek 模型默认只接收文本。对其他纯文本模型，可设 `ZCODE_SUPPORTS_IMAGE=false` 禁止发送图片，恢复会话和压缩上下文时也有效。其他模型首次请求可能收到原图。若服务商将含图请求判为无效（400/422），程序会将图片替换为文字提示并重试一次。重试成功后，同一进程内相同服务商、地址和模型会继续使用文字提示。已保存的附件保持原样。

## Windows 控制台

Windows 下直接将选区以 Unicode 写入剪贴板。剪贴板忙时，备用 PowerShell 命令明确按 UTF-8 读取输入，在 CP936 环境中也能正确复制中文。安装工作区依赖后，在 Windows 上运行 `python -B scripts/verify-windows-clipboard.py` 可验证两种路径，测试不会覆盖桌面剪贴板。

长篇 Markdown 报告保留原生表格和选区。Windows 界面跳过屏幕外的内容块，x64 独立版还会合并相邻宽字符之间重复的颜色和光标指令。运行 `python -B scripts/profile-windows-tui.py bin/slim-zcode.exe wheel zones check-zones`，可对比 Bash 输出、单篇及三篇各 325 行的中文表格报告。

在对话区内，鼠标滚轮单次移动 3 行，快速连续滚动逐步加速至每次 6 行。Windows x64 独立版通过终端滚动区域复用相同行，只重绘变化的单元格，包括侧栏和滚动条。Page Up 和 Page Down 每次翻一屏，保留一行重叠。输入框为空时，Home 和 End 跳至对话开头或结尾，有草稿时保留原来的文本编辑功能。

运行 `python -B scripts/profile-windows-tui.py bin/slim-zcode.exe wheel` 可测试长对话。部分 Windows 10 自带控制台会吞掉滚轮事件，此时将 `ZCODE_QA_CONPTY_DLL` 指向可信的 Windows Terminal `conpty.dll` 完整路径，并确保同目录有配套的 `OpenConsole.exe`。该设置仅供测试脚本使用。

Windows 欢迎页使用静态标志，保留点击、拖选和滚动，关闭全程鼠标移动跟踪。流式文本和推理内容按最长 33 毫秒的窗口合并显示，遇到工具或完成事件时立即刷新。安装 Python 3.11+、`psutil` 和 Git 后，可在 CP936 控制台运行 `python -B scripts/profile-windows-tui.py bin/slim-zcode.exe` 进行本机性能对比。

直接运行 `slim-zcode` 即可，无需先执行 `chcp`。交互界面和单次命令会将所连接的 Windows 控制台临时切换为 UTF-8，正常退出时恢复原始代码页和控制台模式。存在 `WT_SESSION` 时，交互界面默认使用备用屏幕，与 Windows Terminal 的历史滚动区分开。旧控制台默认使用主屏幕。设置 `OTUI_USE_ALTERNATE_SCREEN=true` 或 `false` 可手动覆盖。输入 `/sessions` 可选择已有会话，输入 `/exit` 或连按两次 Ctrl+C 可退出。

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
