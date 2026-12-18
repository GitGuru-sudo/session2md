import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ToolId } from './types.js';

export function claudeHome(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
}

export function codexHome(): string {
  return process.env.CODEX_HOME ?? join(homedir(), '.codex');
}

export function sessionLocations(): Record<ToolId, string> {
  return {
    claude: join(claudeHome(), 'projects'),
    codex: join(codexHome(), 'sessions'),
    gemini: join(process.env.GEMINI_CLI_HOME ?? join(homedir(), '.gemini'), 'tmp'),
    opencode: join(
      process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'),
      'opencode',
      'storage'
    ),
    cursor: join(homedir(), '.cursor'),
  };
}
