import { homedir } from 'node:os';
import { join } from 'node:path';
import { statSync } from 'node:fs';
import { UnsupportedFormatError } from '../errors.js';
import type { Adapter, ReadResult, SessionRef, ToolId } from '../types.js';

export const TOOL: ToolId = 'opencode';
export const schemaVersion = 1;

function opencodeDir(): string {
  return join(
    process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'),
    'opencode',
    'storage'
  );
}

export const opencodeAdapter: Adapter = {
  name: TOOL,
  schemaVersion,
  supported: false,
  detect() {
    try {
      return statSync(opencodeDir()).isDirectory();
    } catch {
      return false;
    }
  },
  list(): SessionRef[] {
    return [];
  },
  async read(): Promise<ReadResult> {
    throw new UnsupportedFormatError('OpenCode adapter not implemented yet');
  },
};
