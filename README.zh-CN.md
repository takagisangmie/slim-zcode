# slim-zcode

[English](README.md) · MIT · Go 1.24+ · **4.2.0-slim.1**

一个单文件终端编程助手。可直接连接三种模型协议，支持会话恢复、并发读取、可编辑审批与本地 JSONL 接口。提示词独立编写，协议、进程管理和打包等组件采用 slim-cdx 的 MIT 许可 Go 代码。程序不内置商业客户端、账号服务、遥测、插件商店、远程配置或自动更新。

## 开始使用

在工作目录运行程序。请把示例网址和模型名换成实际使用的网关和模型。支持关闭回显的终端会隐藏登录时输入的密钥。

```sh
slim-zcode --version
slim-zcode auth login --provider openai --base-url https://gateway.example/v1 --model deepseek/deepseek-v4.1-flash
slim-zcode auth status
slim-zcode -p '找出主要入口并列出文件路径'
slim-zcode -c --mode plan
slim-zcode resume --last
slim-zcode sessions list
slim-zcode fork
slim-zcode --resume SESSION_ID --output-format json -p '总结当前进展'
slim-zcode auth logout
```

在登录、状态或退出命令后加 `--global` 可管理全局凭据。工作区凭据优先。凭据和会话默认保存在 `~/.slim-zcode`，可用 `ZCODE_HOME` 更改目录。Windows 用仅当前用户可访问的受保护 DACL 创建文件。Unix 应用目录权限为 0700，文件为 0600。密钥、会话与撤销快照均为明文私有文件。退出只删除选定凭据文件，父进程的环境变量仍然有效。

| `--provider` | 请求路径 | 密钥和地址环境变量 |
|---|---|---|
| `openai` | `/v1/chat/completions` | `OPENAI_API_KEY`、`OPENAI_BASE_URL` |
| `anthropic` | `/v1/messages` | `ANTHROPIC_API_KEY`、`ANTHROPIC_BASE_URL` |
| `responses` | `/v1/responses` | `OPENAI_API_KEY`、`OPENAI_BASE_URL` |

网关可通过 `ZCODE_PROVIDER`、`ZCODE_BASE_URL`、`ZCODE_MODEL` 和 `ZCODE_API_KEY` 配置。通用密钥请搭配明确的接口地址。只提供供应商专用密钥时，默认连接对应供应商的模型 API。地址可以带 `/v1` 或完整请求路径。命令行选项优先于环境变量，变更已绑定的接口地址时不会自动转发旧密钥。

`-p` 或 `--print` 只执行一轮，未指定文本时读取标准输入。`--output-format` 支持 `text`、`json` 和 `stream-json`，流式 JSONL 以 `result` 收尾。输出上限默认为 32768 token，可用 `--max-tokens` 或 `ZCODE_MAX_TOKENS` 更改。每次模型请求超时 600 秒，输出截断后最多续写两次。HTTP 400 直接返回错误。

## 本地交互和恢复

- Tab 补全命令与路径，↑/↓ 选择提示历史，支持括号粘贴和 Windows ConPTY 连续输入。输入 `@"中文 路径.txt" @diagram.png` 可附加文本与图片。存盘时以说明文字代替图片字节。
- `/help`、`/cmd`、`/status`、`/plan`、`/mode`、`/model`、`/history`、`/branches`、`/fork`、`/mcp`、`/skills`、`/clear`、`/compact`、`/export [新文件]`、`/rewind N`、`/exit` 和 `sessions list` 均由本机处理。未知斜线命令也不会发往模型。使用 `//` 可发送以斜线开头的原文。
- `--continue` 和 `resume --last` 按工作区恢复模型和计划状态，显式传入 `--model` 或 `--mode` 可以覆盖。进程结束后临时审批失效，恢复时 `bypass` 回到 `default`。
- `/plan` 切换计划模式。`/rewind N` 按倒序逐项撤销最近 N 次 Write/Edit。每一步先比对文件摘要，遇到外部改动即停止。Shell、Hook 和其他进程的变更不在自动撤销范围内。新分支使用独立的撤销历史。
- 首轮固定 CLI 指令、`--append-system-prompt` 以及从 `~/.zcode`、最近 Git 根目录到当前目录逐层读取的 AGENTS.md。没有 Git 根时只读取用户和当前目录。后续用 SHA-256 比对变动，在用户消息中追加更新或移除通知。`/compact` 保留最近 12 条文本消息的短摘录，下一轮重建快照。`/clear` 重置上下文并保留文件历史。Anthropic 分别在系统指令、最后一个工具和最后一个用户或工具结果块设置临时缓存标记。

## 权限和扩展

`default` 对修改请求审批。`plan` 在用户退出前阻止工作区写入。`accept-edits` 允许文件编辑，`dont-ask` 拒绝需要询问的动作，`bypass` 在显式权限规则内放行。审批时输入 `y` 单次放行，`s` 在当前会话内批准相同工具和参数，`e` 修改 JSON 参数后重新审核，`n` 拒绝。非交互模式不会等待授权。

配置文件按 `--config file.json`、`ZCODE_CONFIG`、`$ZCODE_HOME/config.json` 的顺序查找。请只使用可信配置。

```json
{
  "permissions": {"Write": "ask", "Edit": "allow", "Bash": "deny", "call_mcp_tool": "ask"},
  "allow_private": false,
  "hooks": {"PreToolUse": [], "PostToolUse": [], "Stop": []},
  "mcpServers": {}
}
```

每个 Hook 是接收 JSON 标准输入的 Shell 命令。前置 Hook 非零退出会阻止工具。MCP 服务器可填 `{"command":"program","args":[],"env":{}}` 或 `{"url":"https://example.org/mcp","headers":{}}`。客户端先初始化，再发送 initialized 通知并携带会话头。只读请求断线后可重连一次，执行结果不明的工具调用不会自动重放。

| 能力 | 工具 |
|---|---|
| 工作区 | Read、Write、Edit、Bash、Glob、Grep、WebFetch |
| 规划 | TodoRead、TodoWrite、EnterPlanMode、ExitPlanMode、AskUserQuestion |
| 委派和发现 | Agent（Explore、general-purpose、fork）、Skill、ToolSearch、DeferredToolCall |
| 状态与计划任务 | ListSessions、ReadSession、CronCreate、CronList、CronDelete |
| MCP | WaitForMcpServers、list_mcp_tools、call_mcp_tool、list_resources、read_resource |

最多并发执行十个独立读取，遇到写操作先等待前面的读取完成。相同工具及参数第三次告警，第四次拦截，第六次终止该轮。技能位于用户或工作区的 `.agents/skills/<名称>/SKILL.md` 和 `.zcode/skills/<名称>/SKILL.md`。`slim-zcode cron run` 在前台按本地时间执行最近会话的五字段数字 cron，也可用 `--resume ID` 指定会话。请避免多个进程同时写同一个会话。退出进程即停止调度。

**运行边界**　原生文件工具检查工作区路径并拒绝链接，子进程会移除疑似密钥的环境变量，输出会遮盖已登记的敏感值。WebFetch 校验 DNS 和重定向，默认拒绝非公网地址，`allow_private` 可放宽此限制。程序没有内容分类器。Shell、Hook 和 MCP 程序继承当前操作系统用户权限，可访问工作区外的文件和网络。请先核对项目、命令、配置和服务地址。模型请求会把提示、附件和工具结果发给选定服务，WebFetch 和外部工具也能按请求联网。

## JSONL 接口

通过 `slim-zcode app-server --stdio` 或 `slim-zcode zcode-protocol-v4` 启动，每行发送一个 JSON 对象。

```jsonl
{"id":"s","method":"subscribe"}
{"id":"1","method":"prompt","params":{"text":"列出入口文件"}}
{"id":"2","method":"prompt","retryOf":"1"}
```

先收到 `ack`，再收到 `snapshot` 或 `result`。会话持久化已接收的 ID 和执行结果。重试返回缓存结果，若上次执行中断则报告结果未知。此本地单会话协议子集还支持 `session/list`、`session/resume`、`session/fork` 和 `model/list`。

## 构建与验证

```sh
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o slim-zcode ./cmd/slim-zcode
go vet ./...
go test -count=1 ./...
```

Windows 单文件打包使用 PowerShell 7。

```powershell
./scripts/fetch-rg.ps1
./scripts/build-standalone.ps1
./scripts/verify.ps1
```

脚本分别校验压缩包和 rg.exe 的 SHA-256。打包时把已验证的载荷、长度、摘要和标记附加到 `bin/slim-zcode.exe`，运行时再次校验提取缓存。Unix 可使用系统 ripgrep。缺少可用的 rg 或设置 `ZCODE_DISABLE_EMBEDDED_RG=1` 时使用 Go 内置搜索，无需在线下载。Windows 依次尝试 pwsh、Windows PowerShell 和 cmd，Unix 使用 bash 或 sh。用户命令或 MCP 配置所需的外部程序需另行安装。

验证脚本在默认和系统精简 PATH 下测试 Windows，通过 `go vet` 检查五个目标，并在 `.build/` 中交叉编译 Unix 测试和二进制。CI 在 Windows、Linux 和 macOS 运行原生测试。`v*` 标签生成 Linux 与 macOS 的 amd64、arm64 版，Windows amd64 版和 `SHA256SUMS.txt`。详见 [许可证](LICENSE) 与 [第三方声明](THIRD_PARTY_NOTICES.md)。

