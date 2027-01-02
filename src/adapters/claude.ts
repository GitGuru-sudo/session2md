import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDirectory, listJsonlFiles, readMessages } from '../io.js';
import type { Adapter, Message, ToolId } from '../types.js';

export const TOOL: ToolId = 'claude';
export const schemaVersion = 3;
function claudeDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
}

function parseClaude(obj: Record<string, unknown>): Message | null {
  if (obj.isMeta === true || obj.isCompactSummary === true) return null;
  if (obj.type !== 'user' && obj.type !== 'assistant') return null;
  if (obj.message === null || typeof obj.message !== 'object')
    throw new SyntaxError('Missing message');
  const m = obj.message as Record<string, unknown>;
  if (m.role !== obj.type) throw new SyntaxError('Invalid role');
  if (typeof m.content !== 'string' && !Array.isArray(m.content))
    throw new SyntaxError('Missing content');
  let text = typeof m.content === 'string' ? m.content : '';
  const tools: NonNullable<Message['toolCalls']> = [];
  if (Array.isArray(m.content)) {
    const texts: string[] = [];
    for (const block of m.content as unknown[]) {
      if (block === null || typeof block !== 'object') continue;
      const b = block as Record<string, unknown>;
      if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
      if (m.role === 'assistant' && b.type === 'tool_use') {
        const input =
          b.input !== null && typeof b.input === 'object'
            ? (b.input as Record<string, unknown>)
            : {};
        const target = [input.file_path, input.command, input.cmd, input.path].find(
          (v) => typeof v === 'string'
        );
        const call = {
          name: typeof b.name === 'string' ? b.name : 'tool',
          target: typeof target === 'string' ? target : undefined,
        };
        if (typeof input.file_path === 'string')
          Object.defineProperty(call, 'filePath', { value: input.file_path, enumerable: false });
        tools.push(call);
      }
    }
    text = texts.join('\n');
  }
  if (text.length === 0 && tools.length === 0) return null;
  const ts = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN;
  return {
    role: obj.type,
    text,
    ts: Number.isFinite(ts) ? ts : undefined,
    toolCalls: tools.length > 0 ? tools : undefined,
  };
}

export const claudeAdapter: Adapter = {
  name: TOOL,
  schemaVersion,
  detect() {
    return isDirectory(claudeDir());
  },
  list(cwd, limit) {
    const root = join(claudeDir(), 'projects');
    if (!isDirectory(root)) return [];
    const encoded = cwd.replace(/[^a-zA-Z0-9-]/g, '-');
    const legacy = cwd.replace(/[/\\:]/g, '-');
    const dir = join(root, encoded);
    return listJsonlFiles(isDirectory(dir) ? dir : join(root, legacy), TOOL, false).slice(0, limit);
  },
  read(ref, start = 0, consume) {
    return readMessages(ref.path, parseClaude, start, consume);
  },
};
