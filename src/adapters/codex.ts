import { homedir } from 'node:os';
import { join } from 'node:path';
import { openSync, readSync, closeSync } from 'node:fs';
import {
  errorCode,
  mapFsError,
  isDirectory,
  listJsonlFiles,
  readMessages,
  samePath,
} from '../io.js';
import type { Adapter, Message, ToolId } from '../types.js';

export const TOOL: ToolId = 'codex';
export const schemaVersion = 3;
function sessionsRoot(): string {
  return join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions');
}

function toolTarget(value: unknown): { target?: string; filePath?: string } {
  if (typeof value === 'string') {
    try {
      return toolTarget(JSON.parse(value));
    } catch {
      return { target: value };
    }
  }
  if (value === null || typeof value !== 'object') return {};
  const input = value as Record<string, unknown>;
  const target = [input.cmd, input.command, input.file_path, input.path].find(
    (v): v is string => typeof v === 'string'
  );
  return {
    ...(target === undefined ? {} : { target }),
    ...(typeof input.file_path === 'string' ? { filePath: input.file_path } : {}),
  };
}

function parseCodex(obj: Record<string, unknown>): Message | null {
  let payload = obj;
  if (obj.type === 'response_item') {
    if (obj.payload === null || typeof obj.payload !== 'object')
      throw new SyntaxError('Missing payload');
    payload = obj.payload as Record<string, unknown>;
  }
  if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
    const details = toolTarget(payload.arguments ?? payload.input);
    const call = {
      name: typeof payload.name === 'string' ? payload.name : 'tool',
      ...(details.target === undefined ? {} : { target: details.target }),
    };
    if (details.filePath !== undefined)
      Object.defineProperty(call, 'filePath', { value: details.filePath, enumerable: false });
    return {
      role: 'assistant',
      text: '',
      toolCalls: [call],
    };
  }
  if (obj.type !== 'response_item' || payload.type !== 'message') return null;
  const role = payload.role;
  if (role !== 'user' && role !== 'assistant') return null;
  if (typeof payload.content !== 'string' && !Array.isArray(payload.content))
    throw new SyntaxError('Missing content');
  const text =
    typeof payload.content === 'string'
      ? payload.content
      : (payload.content as unknown[])
          .map((block) => {
            if (block === null || typeof block !== 'object') return '';
            const b = block as Record<string, unknown>;
            return (b.type === 'input_text' || b.type === 'output_text') &&
              typeof b.text === 'string'
              ? b.text
              : '';
          })
          .filter((value) => value.length > 0)
          .join('\n');
  if (text.length === 0 || /^\s*<environment_context>[\s\S]*<\/environment_context>\s*$/.test(text))
    return null;
  const ts = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN;
  return { role, text, ts: Number.isFinite(ts) ? ts : undefined };
}

/** Incremental chunks avoid truncating session_meta at a fixed 64 KB boundary. */
function metadata(path: string): { title?: string; cwd?: string } {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const parts: Buffer[] = [];
    let total = 0;
    while (total < 512 * 1024) {
      const buffer = Buffer.alloc(4096);
      const length = readSync(fd, buffer, 0, buffer.length, total);
      if (length === 0) break;
      const bytes = buffer.subarray(0, length);
      const newline = bytes.indexOf(0x0a);
      parts.push(newline === -1 ? bytes : bytes.subarray(0, newline));
      total += length;
      if (newline !== -1) break;
    }
    const obj = JSON.parse(Buffer.concat(parts).toString('utf8')) as Record<string, unknown>;
    if (obj.type !== 'session_meta' || obj.payload === null || typeof obj.payload !== 'object')
      return {};
    const p = obj.payload as Record<string, unknown>;
    return {
      cwd: typeof p.cwd === 'string' ? p.cwd : undefined,
      title: typeof (p.id ?? p.session_id) === 'string' ? String(p.id ?? p.session_id) : undefined,
    };
  } catch (error) {
    if (errorCode(error) === 'EACCES' || errorCode(error) === 'EPERM') mapFsError(error, path);
    return {};
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export const codexAdapter: Adapter = {
  name: TOOL,
  schemaVersion,
  detect() {
    return isDirectory(sessionsRoot());
  },
  list(cwd, limit) {
    const out = [];
    // Newest first: a single export stops as soon as a matching project is found.
    for (const ref of listJsonlFiles(sessionsRoot(), TOOL)) {
      const info = metadata(ref.path);
      if (cwd.length > 0 && (info.cwd === undefined || !samePath(info.cwd, cwd))) continue;
      out.push({ ...ref, ...info });
      if (limit !== undefined && out.length >= limit) break;
    }
    return out;
  },
  read(ref, start = 0, consume) {
    return readMessages(ref.path, parseCodex, start, consume);
  },
};
