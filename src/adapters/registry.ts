import { claudeAdapter } from './claude.js';
import { codexAdapter } from './codex.js';
import { geminiAdapter } from './gemini.js';
import { opencodeAdapter } from './opencode.js';
import { cursorAdapter } from './cursor.js';
import type { Adapter, ToolId } from '../types.js';

export const ADAPTERS: Adapter[] = [
  claudeAdapter,
  codexAdapter,
  geminiAdapter,
  opencodeAdapter,
  cursorAdapter,
];

export function findAdapter(name: ToolId): Adapter | undefined {
  return ADAPTERS.find((a) => a.name === name);
}

export function detectAll(): Adapter[] {
  return ADAPTERS.filter((a) => a.supported !== false && a.detect());
}
