import { join } from "node:path";
import { redactPatterns } from "./core/redact.js";
import { normalizeMessages } from "./core/normalize.js";
import { render } from "./core/render.js";
import { findAdapter, detectAll } from "./adapters/registry.js";
import { SessionNotFoundError, UnsupportedFormatError } from "./errors.js";
import type {
  ExportResult,
  ExportSessionOptions,
  ListSessionsOptions,
  Message,
  SessionRef,
  ToolId,
} from "./types.js";

export {
  SessionNotFoundError,
  UnsupportedFormatError,
} from "./errors.js";
export type { ToolId, SessionRef, ExportResult, Message } from "./types.js";

const TOOL_HINTS: Record<ToolId, string> = {
  claude: "Set CLAUDE_CONFIG_DIR if installed elsewhere.",
  codex: "Set CODEX_HOME if installed elsewhere.",
  gemini: "Set GEMINI_CLI_HOME if installed elsewhere.",
  opencode: "OpenCode storage path: ~/.local/share/opencode/storage",
  cursor: "Cursor path: ~/.cursor/",
};

const SESSION_DIR_HINTS: Record<ToolId, string> = {
  claude: "in ~/.claude/projects/<encoded-cwd>/",
  codex: "in ~/.codex/sessions/YYYY/MM/DD/",
  gemini: "in ~/.gemini/tmp/*/chats/",
  opencode: "in ~/.local/share/opencode/storage/",
  cursor: "in ~/.cursor/",
};

export function adapterSchemaVersions(): Record<ToolId, number> {
  const out: Record<ToolId, number> = {} as Record<ToolId, number>;
  for (const a of detectAll()) {
    out[a.name] = a.schemaVersion;
  }
  return out;
}

function resolveTool(from: ToolId | "auto" | undefined, cwd: string): ToolId {
  if (from && from !== "auto") return from;
  let best: { ref: SessionRef; mtime: number } | null = null;
  let bestTool: ToolId | null = null;
  for (const adapter of detectAll()) {
    const refs = adapter.list(cwd);
    const ref = refs[0];
    if (!ref) continue;
    if (!best || ref.mtimeMs > best.mtime) {
      best = { ref, mtime: ref.mtimeMs };
      bestTool = adapter.name;
    }
  }
  if (!bestTool) {
    throw new SessionNotFoundError(
      `No sessions found for cwd "${cwd}". Use --from <claude|codex|gemini|opencode|cursor>.`
    );
  }
  return bestTool;
}

export async function listSessions(
  options: ListSessionsOptions = {}
): Promise<SessionRef[]> {
  const cwd = options.cwd ?? process.cwd();
  const from = options.from ?? "auto";
  const tool = resolveTool(from, cwd);
  const adapter = findAdapter(tool);
  if (!adapter) {
    throw new SessionNotFoundError(`Adapter for tool "${tool}" is not available`);
  }
  const sessions = adapter.list(cwd);
  if (sessions.length === 0) {
    throw new SessionNotFoundError(`No ${tool} sessions found for cwd "${cwd}".`);
  }
  return sessions;
}

export async function exportSession(
  options: ExportSessionOptions = {}
): Promise<ExportResult> {
  const cwd = options.cwd ?? process.cwd();
  const from = options.from ?? "auto";
  const redact = options.redact ?? true;
  const dryRun = options.dryRun ?? false;
  const out = options.out;

  const tool = resolveTool(from, cwd);
  const adapter = findAdapter(tool);
  if (!adapter) {
    throw new SessionNotFoundError(`Adapter for tool "${tool}" is not available`);
  }

  const sessions = adapter.list(cwd);
  if (sessions.length === 0) {
    throw new SessionNotFoundError(
      `No ${tool} sessions found ${SESSION_DIR_HINTS[tool]}. ${TOOL_HINTS[tool]}`
    );
  }
  const session = sessions[0];

  let result: { messages: Message[]; skipped: number };
  try {
    result = await adapter.read(session);
  } catch (err) {
    if (err instanceof UnsupportedFormatError) throw err;
    throw new UnsupportedFormatError(
      `Failed to read ${tool} session at ${session.path}: ${errorMessage(err)}`
    );
  }

  const normalized = normalizeMessages(result.messages);
  let redacted = normalized;
  let redactCount = 0;
  if (redact) {
    const outMsgs: Message[] = [];
    for (const m of normalized) {
      const { text, count } = redactPatterns(m.text);
      redactCount += count;
      outMsgs.push({ ...m, text });
    }
    redacted = outMsgs;
  }

  const markdown = render(redacted);

  const outPath = out ?? join(cwd, "CONVERSATION.md");

  if (dryRun) {
    return {
      outPath,
      messageCount: redacted.length,
      skippedLines: result.skipped,
      tool,
      session,
    };
  }

  await writeFileAtomic(outPath, markdown);

  return {
    outPath,
    messageCount: redacted.length,
    skippedLines: result.skipped + redactCount,
    tool,
    session,
  };
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const { writeFile } = await import("node:fs/promises");
  const tmp = `${filePath}.tmp.${process.pid}`;
  await writeFile(tmp, content, { mode: 0o600 });
  const { rename } = await import("node:fs/promises");
  await rename(tmp, filePath);
}
