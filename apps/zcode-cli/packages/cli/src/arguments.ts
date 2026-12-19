import { parseArgs } from "node:util";

const SINGLE_DASH_LONG_FLAGS = new Set([
  "api-key",
  "base-url",
  "context-window",
  "continue",
  "cwd",
  "help",
  "json",
  "last",
  "locale",
  "max-tokens",
  "max-turns",
  "mode",
  "model",
  "no-color",
  "output-format",
  "permission-mode",
  "print",
  "prompt",
  "provider",
  "resume",
  "verbose",
  "version",
]);

export function normalizeCliArgv(argv: readonly string[]): string[] {
  const normalized: string[] = [];
  let stopNormalization = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--") {
      stopNormalization = true;
      normalized.push(arg);
      continue;
    }
    if (stopNormalization) {
      normalized.push(arg);
      continue;
    }
    if (arg === "--permission-mode") {
      normalized.push("--mode");
      continue;
    }
    if (arg.startsWith("--permission-mode=")) {
      normalized.push(`--mode=${arg.slice("--permission-mode=".length)}`);
      continue;
    }
    if (arg.startsWith("-p=")) {
      normalized.push(`--prompt=${arg.slice(3)}`);
      continue;
    }
    if (arg.startsWith("--print=")) {
      normalized.push(`--prompt=${arg.slice("--print=".length)}`);
      continue;
    }
    if (arg.startsWith("-") && !arg.startsWith("--") && arg.length > 2) {
      const equalsIdx = arg.indexOf("=");
      const rawName = equalsIdx >= 0 ? arg.slice(1, equalsIdx) : arg.slice(1);
      if (SINGLE_DASH_LONG_FLAGS.has(rawName)) {
        const mappedName = rawName === "permission-mode" ? "mode" : rawName;
        normalized.push(
          equalsIdx >= 0 ? `--${mappedName}${arg.slice(equalsIdx)}` : `--${mappedName}`,
        );
        continue;
      }
    }
    normalized.push(arg);
  }
  return normalized;
}

export const parseGlobalArgs = (argv: string[]) =>
  parseArgs({
    allowPositionals: true,
    args: normalizeCliArgv(argv),
    options: {
      help: {
        short: "h",
        type: "boolean",
      },
      json: {
        type: "boolean",
      },
      "output-format": {
        type: "string",
      },
      "no-color": {
        type: "boolean",
      },
      "no-browser": {
        type: "boolean",
      },
      "browser-use": {
        type: "string",
      },
      "browser-executable": {
        type: "string",
      },
      "browser-state": {
        type: "string",
      },
      "no-browser-state": {
        type: "boolean",
      },
      print: {
        short: "p",
        type: "boolean",
      },
      prompt: {
        type: "string",
      },
      "memory-bench": {
        type: "boolean",
      },
      attach: {
        multiple: true,
        type: "string",
      },
      cwd: {
        type: "string",
      },
      locale: {
        type: "string",
      },
      resume: {
        type: "string",
      },
      last: {
        type: "boolean",
      },
      target: {
        type: "string",
      },
      "target-replace": {
        type: "boolean",
      },
      continue: {
        short: "c",
        type: "boolean",
      },
      force: {
        short: "f",
        type: "boolean",
      },
      provider: {
        type: "string",
      },
      "base-url": {
        type: "string",
      },
      "api-key": {
        type: "string",
      },
      model: {
        short: "m",
        type: "string",
      },
      "max-tokens": {
        type: "string",
      },
      "context-window": {
        type: "string",
      },
      "max-turns": {
        type: "string",
      },
      "toolsearch-mode": { type: "string" },
      "total-tokens-reminder": { type: "string" },
      "agent-always-background": { type: "string" },
      "force-mcs": {
        type: "boolean",
      },
      mode: {
        type: "string",
      },
      verbose: {
        type: "boolean",
      },
      version: {
        short: "v",
        type: "boolean",
      },
      "prepare-storage": { type: "boolean" },
      stdio: {
        type: "boolean",
      },
      surface: {
        type: "string",
      },
      "workflow-mode": {
        type: "string",
      },
      // `zcode plugins` 子命令旗标：strict 解析器要求
      // 在全局注册，run.ts 收集后透传给 plugins-command，不污染其他命令的选项语义。
      all: {
        short: "a",
        type: "boolean",
      },
      available: {
        type: "boolean",
      },
      "keep-data": {
        type: "boolean",
      },
      scope: {
        short: "s",
        type: "string",
      },
      sparse: {
        multiple: true,
        type: "string",
      },
    },
    strict: true,
  });

/** 入口与命令路由复用同一参数定义，不能把 prompt/cwd 的值误当成协议命令。 */
export function isProtocolServerInvocation(argv: string[]): boolean {
  try {
    const parsed = parseGlobalArgs(argv);
    const cmd = parsed.positionals[0];
    return (
      parsed.values.prompt === undefined &&
      parsed.values.print !== true &&
      parsed.values.target === undefined &&
      !parsed.values.help &&
      !parsed.values.version &&
      (cmd === "app-server" || cmd === "agent-server" || cmd === "v4")
    );
  } catch {
    return argv[0] === "app-server" || argv[0] === "agent-server" || argv[0] === "v4";
  }
}

const DISALLOWED_TOOLS_FLAGS = new Set(["--disallowedTools", "--disallowed-tools"]);

export const extractDisallowedToolsArgs = (
  argv: readonly string[],
): { args: string[]; toolDisallowlist?: readonly string[] } => {
  const args: string[] = [];
  const values: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    const equalsMatch = arg.match(/^(--disallowedTools|--disallowed-tools)=(.*)$/);
    if (equalsMatch) {
      values.push(equalsMatch[2] ?? "");
      continue;
    }

    if (!DISALLOWED_TOOLS_FLAGS.has(arg)) {
      args.push(arg);
      continue;
    }

    let consumed = false;
    while (index + 1 < argv.length && !isCliOptionToken(argv[index + 1]!)) {
      values.push(argv[index + 1]!);
      index += 1;
      consumed = true;
    }
    if (!consumed) {
      throw new Error(`${arg} requires at least one tool.`);
    }
  }

  return {
    args,
    toolDisallowlist: normalizeCliToolRuleList(values),
  };
};

const isCliOptionToken = (value: string): boolean => value === "--" || /^-[^-]?|^--/.test(value);

const normalizeCliToolRuleList = (values: readonly string[]): readonly string[] | undefined => {
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    for (const part of splitCliToolRules(value)) {
      const rule = normalizeCliToolRule(part);
      if (!rule || seen.has(rule)) continue;
      seen.add(rule);
      normalized.push(rule);
    }
  }
  return normalized.length > 0 ? normalized : undefined;
};

const splitCliToolRules = (value: string): readonly string[] => {
  const rules: string[] = [];
  let current = "";
  let inToolArgs = false;
  const flush = () => {
    const rule = current.trim();
    if (rule) rules.push(rule);
    current = "";
  };

  for (const char of value) {
    switch (char) {
      case "(":
        inToolArgs = true;
        current += char;
        break;
      case ")":
        inToolArgs = false;
        current += char;
        break;
      case ",":
        if (inToolArgs) {
          current += char;
        } else {
          flush();
        }
        break;
      case " ":
        if (inToolArgs) {
          current += char;
        } else {
          flush();
        }
        break;
      default:
        current += char;
        break;
    }
  }
  flush();
  return rules;
};

const normalizeCliToolRule = (rule: string): string => {
  if (!rule) return "";
  if (rule === "web_search") return "WebSearch";
  if (rule.startsWith("web_search(")) return `WebSearch${rule.slice("web_search".length)}`;
  return rule;
};
