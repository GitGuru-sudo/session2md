import { homedir } from 'node:os';
import { join } from 'node:path';
import { statSync } from 'node:fs';
import { UnsupportedFormatError } from '../errors.js';
import type { Adapter, ReadResult, SessionRef, ToolId } from '../types.js';

export const TOOL: ToolId = 'cursor';
export const schemaVersion = 3;

function cursorDir(): string {
  return join(homedir(), '.cursor');
}

export const cursorAdapter: Adapter = {
  name: TOOL,
  schemaVersion,
  supported: false,
  detect() {
    try {
      return statSync(cursorDir()).isDirectory();
    } catch {
      return false;
    }
  },
  list(): SessionRef[] {
    return [];
  },
  async read(): Promise<ReadResult> {
    throw new UnsupportedFormatError('Cursor adapter not implemented yet');
  },
};
