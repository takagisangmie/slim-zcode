package main

import (
	"strings"
	"zcode/internal/provider"
)

type spec struct{ name, description, fields string }

var specs = []spec{
	{"Read", "Read a workspace file. Optional offset is one-based.", "file_path offset:integer? limit:integer?"},
	{"Write", "Replace the complete file atomically.", "file_path content"},
	{"Edit", "Replace a literal in a file. Match once unless replace_all.", "file_path old_string new_string replace_all:boolean?"},
	{"Bash", "Run a command in the workspace using the current platform shell. Timeout in milliseconds.", "command timeout:integer?"},
	{"Glob", "List matching files. ** matches subdirectories.", "pattern path?"},
	{"Grep", "Search by regular expression.", "pattern path?"},
	{"WebFetch", "Fetch readable text from an HTTP(S) URL.", "url"},
	{"TodoRead", "Show current todos.", ""},
	{"TodoWrite", "Replace the todo list.", "todos:array"},
	{"EnterPlanMode", "Switch to read-only planning.", ""},
	{"ExitPlanMode", "Request user approval to leave planning.", "plan?"},
	{"AskUserQuestion", "Ask the interactive user for input.", "question"},
	{"Agent", "Delegate a task. Choose Explore (read only), general-purpose or fork (inherit conversation).", "prompt subagent_type?"},
	{"Skill", "Load skill instructions by name.", "skill"},
	{"ToolSearch", "Find available tools by substring.", "query"},
	{"DeferredToolCall", "Invoke a named tool with its original arguments and permissions.", "name arguments:object"},
	{"CronCreate", "Schedule a prompt with five numeric cron fields. Runs only while the user runs cron run.", "cron prompt"},
	{"CronList", "List stored recurring task specifications.", ""},
	{"CronDelete", "Remove a task specification by ID.", "id"},
	{"ListSessions", "List sessions for this workspace.", ""},
	{"ReadSession", "Read a session transcript.", "session_id"},
	{"WaitForMcpServers", "Initialize configured MCP servers.", ""},
	{"list_mcp_tools", "Enumerate tools on a configured server.", "server"},
	{"call_mcp_tool", "Call a server tool.", "server name arguments:object"},
	{"list_resources", "List MCP resources.", "server"},
	{"read_resource", "Read an MCP resource URI.", "server uri"},
}
var catalog = func() []provider.Tool {
	var result []provider.Tool
	for _, s := range specs {
		props := Object{}
		required := []string{}
		for _, field := range strings.Fields(s.fields) {
			name, kind, _ := strings.Cut(strings.TrimSuffix(field, "?"), ":")
			p := Object{"type": first(kind, "string")}
			if kind == "array" {
				p["items"] = Object{"type": "object"}
			}
			props[name] = p
			if !strings.HasSuffix(field, "?") {
				required = append(required, name)
			}
		}
		result = append(result, provider.Tool{Name: s.name, Description: s.description, Schema: Object{"type": "object", "properties": props, "required": required}})
	}
	return result
}()
