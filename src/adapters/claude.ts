import { homedir } from "node:os";
import { join } from "node:path";
import { readdirSync, statSync } from "node:fs";
import { streamLines } from "../io.js";
import type { Adapter, Message, ReadResult, SessionRef, ToolId } from "../types.js";

export const TOOL: ToolId = "claude";
export const schemaVersion = 1;

function claudeDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
}

function encodeCwd(cwd: string): string {
  return cwd.replace(/[/\\:]/g, "-");
}

function projectsDir(cwd: string): string {
  return join(claudeDir(), "projects", encodeCwd(cwd));
}

function dirExists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function listJsonlFiles(dir: string): SessionRef[] {
  const refs: SessionRef[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return refs;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      refs.push(...listJsonlFiles(full));
    } else if (entry.name.endsWith(".jsonl")) {
      try {
        const st = statSync(full);
        refs.push({
          tool: TOOL,
          path: full,
          mtimeMs: st.mtimeMs,
          size: st.size,
        });
      } catch {
        // skip unreadable files
      }
    }
  }
  return refs;
}

function blockText(block: unknown): string {
  if (!block || typeof block !== "object") return "";
  const b = block as Record<string, unknown>;
  if (b.type === "text" && typeof b.text === "string") return b.text;
  return "";
}

function extractContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(blockText).filter(Boolean).join("\n");
  return "";
}

function claudeTarget(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const i = input as Record<string, unknown>;
  if (typeof i.file_path === "string") return i.file_path;
  if (typeof i.command === "string") return i.command;
  return undefined;
}

function parseClaudeLine(line: string): Message | null {
  let obj: unknown;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  const o = obj as Record<string, unknown>;
  if (o.type !== "user" && o.type !== "assistant") return null;
  const message = o.message;
  if (!message || typeof message !== "object") return null;
  const m = message as Record<string, unknown>;
  if (m.role !== o.type) return null;
  const role = m.role as "user" | "assistant";
  const text = extractContentText(m.content);
  const ts = typeof o.timestamp === "string" ? Date.parse(o.timestamp) : undefined;
  if (role === "user") {
    return { role, text, ts: Number.isFinite(ts ?? 0) ? ts : undefined };
  }
  const toolCalls: Array<{ name: string; target?: string }> = [];
  const content = m.content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const b = block as Record<string, unknown>;
      if (b.type !== "tool_use") continue;
      const input = b.input;
      toolCalls.push({
        name: typeof b.name === "string" ? b.name : "tool",
        target: claudeTarget(input),
      });
    }
  }
  return {
    role,
    text,
    ts: Number.isFinite(ts ?? 0) ? ts : undefined,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
  };
}

export const claudeAdapter: Adapter = {
  name: TOOL,
  schemaVersion,
  detect() {
    return dirExists(claudeDir());
  },
  list(cwd: string): SessionRef[] {
    return listJsonlFiles(projectsDir(cwd)).sort(
      (a, b) => b.mtimeMs - a.mtimeMs
    );
  },
  async read(ref: SessionRef): Promise<ReadResult> {
    const messages: Message[] = [];
    let skipped = 0;
    for await (const line of streamLines(ref.path)) {
      const msg = parseClaudeLine(line);
      if (!msg) {
        skipped += 1;
        continue;
      }
      messages.push(msg);
    }
    return { messages, skipped };
  },
};
