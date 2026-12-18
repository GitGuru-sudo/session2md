import { homedir } from 'node:os';
import { join } from 'node:path';
import { statSync } from 'node:fs';
import { UnsupportedFormatError } from '../errors.js';
import type { Adapter, ReadResult, SessionRef, ToolId } from '../types.js';

export const TOOL: ToolId = 'gemini';
export const schemaVersion = 1;

function geminiDir(): string {
  return process.env.GEMINI_CLI_HOME ?? join(homedir(), '.gemini');
}

export const geminiAdapter: Adapter = {
  name: TOOL,
  schemaVersion,
  supported: false,
  detect() {
    try {
      return statSync(join(geminiDir(), 'tmp')).isDirectory();
    } catch {
      return false;
    }
  },
  list(): SessionRef[] {
    return [];
  },
  async read(): Promise<ReadResult> {
    throw new UnsupportedFormatError('Gemini CLI adapter not implemented yet');
  },
};
