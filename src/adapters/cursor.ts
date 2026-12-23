import { homedir } from 'node:os';
import { join } from 'node:path';
import { statSync } from 'node:fs';
import { listJsonlFiles, readMessages } from '../io.js';
import type { Adapter, Message, ToolId } from '../types.js';

export const TOOL: ToolId = 'cursor';
export const schemaVersion = 4;

function cursorProjectDir(cwd: string): string {
  const encoded = cwd.replace(/[^a-zA-Z0-9-]/g, '-');
  return join(homedir(), '.cursor', 'projects', encoded, 'agent-transcripts');
}

function parseCursor(obj: Record<string, unknown>): Message | null {
  if (obj.role !== 'user' && obj.role !== 'assistant') return null;
  if (obj.message === null || typeof obj.message !== 'object')
    throw new SyntaxError('Missing message');
  const message = obj.message as Record<string, unknown>;
  if (typeof message.content !== 'string') throw new SyntaxError('Missing content');
  return { role: obj.role, text: message.content };
}

export const cursorAdapter: Adapter = {
  name: TOOL,
  schemaVersion,
  detect() {
    try {
      return statSync(join(homedir(), '.cursor')).isDirectory();
    } catch {
      return false;
    }
  },
  list(cwd, limit) {
    return listJsonlFiles(cursorProjectDir(cwd), TOOL).slice(0, limit);
  },
  read(ref, start = 0, consume) {
    return readMessages(ref.path, parseCursor, start, consume);
  },
};
