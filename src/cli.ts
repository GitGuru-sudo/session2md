#!/usr/bin/env node
import { exportSession, listSessions } from "./index.js";
import { Session2mdError } from "./errors.js";
import { loadConfig } from "./config.js";
import type { ResolvedConfig, ToolId } from "./types.js";

const VERSION = "0.1.0";

const HELP = `session2md - export AI coding CLI session conversations to Markdown

Usage:
  session2md [command] [flags]
  document [flags]   Export the latest session for the cwd to ./CONVERSATION.md (default command)

Flags:
  --from <claude|codex|gemini|opencode|cursor>
                     Choose the tool (default: auto-detect newest session for cwd)
  --all              Export every session for the cwd
  --list             List detected sessions instead of exporting
  --out <path>       Write output to this path (default: ./CONVERSATION.md)
  --json             Print machine-readable JSON result
  --quiet            Suppress informational output
  --verbose          Verbose logging
  --dry-run          Show what would be done without writing
  --debug            Show stack traces and debug diagnostics
  --no-cache         Disable session index cache
  --no-redact        Disable secret redaction
  --version          Print version and exit
  --help             Show this help

Examples:
  session2md                                   # export latest session -> ./CONVERSATION.md
  session2md document --from claude --out ./chat.md
  session2md --list --from codex               # list Codex sessions
  session2md --json --from claude              # JSON result
  SESSION2MD_FROM=codex session2md             # default tool via env var

Commands:
  document           Export a session (default)
  install            Install slash commands for Claude Code and Codex
  install-hooks      Configure auto-save hooks after every turn
  doctor             Show detected tools, paths, config and hook logs
  cache clear        Clear the session index cache
  completion <shell> Generate shell completion (bash|zsh|fish)

Privacy: no network calls, no LLM calls, no telemetry. Reads local session files only.
Redaction of secrets is on by default (--no-redact to disable).
`;

export function parseArgs(argv: string[]): {
  command: string;
  flags: Record<string, string | boolean>;
  args: string[];
} {
  const flags: Record<string, string | boolean> = {};
  let args: string[] = [];
  let command = "document";

  const toCamel = (s: string): string =>
    s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      rest.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--no-")) {
      const base = a.slice(5);
      flags["no" + base[0].toUpperCase() + toCamel(base.slice(1))] = false;
      continue;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = toCamel(a.slice(2, eq !== -1 ? eq : a.length));
      const value =
        eq !== -1
          ? a.slice(eq + 1)
          : i + 1 < argv.length && !argv[i + 1].startsWith("-")
            ? argv[++i]
            : true;
      flags[name] = value;
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        flags[a[j]] = true;
      }
      continue;
    }
    rest.push(a);
  }
  args = rest;
  if (args.length > 0) {
    const first = args[0];
    const known = [
      "document",
      "install",
      "install-hooks",
      "doctor",
      "cache",
      "completion",
    ];
    if (known.includes(first)) {
      command = first;
      args.shift();
    } else {
      command = first;
    }
  }
  return { command, flags, args };
}

export async function run(argv: string[]): Promise<number> {
  let config: ResolvedConfig | undefined;
  try {
    const parsed = parseArgs(argv.slice(2));
    if (parsed.flags.version) {
      console.log(VERSION);
      return 0;
    }
    if (parsed.flags.help || parsed.flags.h) {
      console.log(HELP);
      return 0;
    }
    config = loadConfig(parsed.flags as Record<string, string | boolean | undefined>);

    const exit = await dispatch(parsed.command, parsed.args, config);
    return exit;
  } catch (err) {
    if (err instanceof Session2mdError) {
      if (!config || config.debug) {
        console.error(err instanceof Error ? err.stack ?? err.message : String(err));
      } else {
        console.error(err.message);
      }
      return err.exitCode;
    }
    if (err instanceof Error) {
      if (config?.debug) {
        console.error(err.stack ?? err.message);
      } else {
        console.error(err.message);
      }
      return 1;
    }
    console.error(String(err));
    return 1;
  }
}

async function dispatch(
  command: string,
  args: string[],
  config: ResolvedConfig
): Promise<number> {
  switch (command) {
    case "document":
      return handleDocument(args, config);
    case "install":
      return handleInstall(config);
    case "install-hooks":
      return handleInstallHooks(config);
    case "doctor":
      return handleDoctor(config);
    case "cache":
      return handleCache(args, config);
    case "completion":
      return handleCompletion(args);
    default:
      console.error(`Unknown command: ${command}`);
      return 2;
  }
}

async function handleDocument(_args: string[], config: ResolvedConfig): Promise<number> {
  const cwd = process.cwd();
  try {
    if (config.list) {
      const sessions = await listSessions({ from: config.from as ToolId | "auto", cwd });
      if (config.json) {
        console.log(JSON.stringify(sessions, null, 2));
      } else {
        for (const s of sessions) {
          console.log(`${s.tool}\t${s.path}\t${s.mtimeMs}`);
        }
      }
      return 0;
    }

    const result = await exportSession({
      from: config.from as ToolId | "auto",
      cwd,
      out: config.out,
      redact: !config.noRedact,
      dryRun: config.dryRun,
    });

    if (config.json) {
      console.log(
        JSON.stringify(
          {
            outPath: result.outPath,
            messageCount: result.messageCount,
            skippedLines: result.skippedLines,
            tool: result.tool,
            session: result.session,
          },
          null,
          2
        )
      );
    } else if (!config.quiet) {
      if (config.dryRun) {
        console.log(`[dry-run] would write ${result.outPath}`);
      } else {
        console.log(result.outPath);
      }
    }
    return 0;
  } catch (err) {
    return handleError(err, config);
  }
}

async function handleInstall(config: ResolvedConfig): Promise<number> {
  if (!config.quiet) {
    console.log("install: not implemented in this phase");
  }
  return 0;
}

async function handleInstallHooks(config: ResolvedConfig): Promise<number> {
  if (!config.quiet) {
    console.log("install-hooks: not implemented in this phase");
  }
  return 0;
}

async function handleDoctor(config: ResolvedConfig): Promise<number> {
  if (!config.quiet) {
    console.log("doctor: not implemented in this phase");
  }
  return 0;
}

async function handleCache(args: string[], config: ResolvedConfig): Promise<number> {
  if (args[0] === "clear") {
    if (!config.quiet) {
      console.log("cache clear: not implemented in this phase");
    }
    return 0;
  }
  console.error("Unknown cache subcommand. Use: cache clear");
  return 2;
}

async function handleCompletion(args: string[]): Promise<number> {
  const shell = args[0];
  if (!shell || !["bash", "zsh", "fish"].includes(shell)) {
    console.error("Usage: completion <bash|zsh|fish>");
    return 2;
  }
  console.log(`# completion for ${shell} not implemented in this phase`);
  return 0;
}

function handleError(err: unknown, config: ResolvedConfig): number {
  if (err instanceof Session2mdError) {
    console.error(err.message);
    return err.exitCode;
  }
  if (err instanceof Error) {
    if (config.debug) {
      console.error(err.stack ?? err.message);
    } else {
      console.error(err.message);
    }
    return 1;
  }
  console.error(String(err));
  return 1;
}

let shuttingDown = false;

function registerSignalHandlers(): void {
  const cleanup = () => {
    if (shuttingDown) return;
    shuttingDown = true;
  };
  process.on("SIGINT", () => {
    cleanup();
    process.exit(130);
  });
  process.on("uncaughtException", (err) => {
    console.error(`Fatal: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
  process.on("unhandledRejection", (reason) => {
    console.error(`Fatal: ${reason instanceof Error ? reason.message : String(reason)}`);
    process.exit(1);
  });
}

if (process.argv[1] && process.argv[1].endsWith("cli.js")) {
  registerSignalHandlers();
  run(process.argv).then((code) => process.exit(code));
}
