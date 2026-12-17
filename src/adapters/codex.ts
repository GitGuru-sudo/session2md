import { homedir } from "node:os";
import { join } from "node:path";
import { openSync, readSync, closeSync, readdirSync, statSync } from "node:fs";
import { streamLines } from "../io.js";
import type { Adapter, Message, ReadResult, SessionRef, ToolId } from "../types.js";

export const TOOL: ToolId = "codex";
export const schemaVersion = 1;

function codexDir(): string {
  return process.env.COXDEX_HOME ?? process.env.CODEX_HOME ?? join(homedir(), ".codex");
}

function sessionsRoot(): string {
  return join(codexDir(), "sessions");
}

function dirExists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function walkJsonl(dir: string): SessionRef[] {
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
      refs.push(...walkJsonl(full));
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
  if ((b.type === "input_text" || b.type === "output_text") && typeof b.text === "string") {
    return b.text;
  }
  return "";
}

function extractContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(blockText).filter(Boolean).join("\n");
  return "";
}

function parseCodexLine(line: string): Message | null {
  let obj: unknown;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  const o = obj as Record<string, unknown>;
  const type = o.type;
  if (type === "response_item") {
    const payload = o.payload;
    if (!payload || typeof payload !== "object") return null;
    const p = payload as Record<string, unknown>;
    if (p.type !== "message") return null;
    const role = p.role;
    if (role !== "user" && role !== "assistant") return null;
    return {
      role: role as "user" | "assistant",
      text: extractContentText(p.content),
      ts: typeof o.timestamp === "string" ? Date.parse(o.timestamp) : undefined,
    };
  }
  if (type === "custom_tool_call") {
    const input = o.input;
    return {
      role: "assistant",
      text: "",
      toolCalls: [{ name: typeof o.name === "string" ? o.name : "tool", target: typeof input === "string" ? input : undefined }],
    };
  }
  return null;
}

export const codexAdapter: Adapter = {
  name: TOOL,
  schemaVersion,
  detect() {
    return dirExists(sessionsRoot());
  },
  list(cwd: string): SessionRef[] {
    const all = walkJsonl(sessionsRoot());
    const out: SessionRef[] = [];
    for (const ref of all) {
      try {
        const title = codexTitleSync(ref.path);
        if (cwd && title.cwd && !samePath(title.cwd, cwd)) continue;
        out.push({ ...ref, title: title.title, cwd: title.cwd });
      } catch {
        out.push(ref);
      }
    }
    return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  },
  async read(ref: SessionRef): Promise<ReadResult> {
    const messages: Message[] = [];
    let skipped = 0;
    for await (const line of streamLines(ref.path)) {
      const msg = parseCodexLine(line);
      if (!msg) {
        skipped += 1;
        continue;
      }
      messages.push(msg);
    }
    return { messages, skipped };
  },
};

function codexTitleSync(filePath: string): { title?: string; cwd?: string } {
  try {
    const fd = openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(64 * 1024);
      const bytesRead = readSync(fd, buf, 0, buf.length, 0);
      const chunk = buf.subarray(0, bytesRead).toString("utf8");
      const line = chunk.split("\n", 1)[0];
      let obj: unknown;
      try {
        obj = JSON.parse(line);
      } catch {
        return {};
      }
      if (!obj || typeof obj !== "object") return {};
      const o = obj as Record<string, unknown>;
      if (o.type !== "session_meta") return {};
      const p = o.payload;
      if (p && typeof p === "object") {
        const pp = p as Record<string, unknown>;
        return {
          title: typeof pp.session_id === "string" ? pp.session_id : undefined,
          cwd: typeof pp.cwd === "string" ? pp.cwd : undefined,
        };
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    // ignore
  }
  return {};
}

function samePath(a: string, b: string): boolean {
  const na = a.replace(/[/\\]/g, "/").toLowerCase();
  const nb = b.replace(/[/\\]/g, "/").toLowerCase();
  return na === nb;
}
