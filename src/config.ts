import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ResolvedConfig } from './types.js';
import { UsageError } from './errors.js';

const DEFAULTS: ResolvedConfig = {
  from: 'auto',
  all: false,
  list: false,
  out: undefined,
  json: false,
  quiet: false,
  verbose: false,
  dryRun: false,
  debug: false,
  noCache: false,
  noRedact: false,
  merge: false,
  mkdir: false,
  force: false,
  hook: false,
  since: undefined,
  stdout: false,
  copy: false,
  format: 'markdown',
  toc: false,
};

type FlagValue = string | boolean | undefined;

function parseBool(value: unknown): boolean {
  if (value === undefined || value === null) {
    return false;
  }
  const s = String(value).toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

function coerce(key: string, value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  const d = (DEFAULTS as unknown as Record<string, unknown>)[key];
  if (typeof d === 'boolean') {
    return parseBool(value);
  }
  return String(value);
}

function loadEnv(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const prefix = 'SESSION2MD_';
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith(prefix)) {
      const suffix = k.slice(prefix.length).replace(/_/g, '').toLowerCase();
      const key = Object.keys(DEFAULTS).find((name) => name.toLowerCase() === suffix);
      if (key !== undefined) {
        out[key] = v;
      }
    }
  }
  return out;
}

export function hookEnabledFromEnv(): boolean {
  return parseBool(loadEnv().hook);
}

function loadJsonConfig(filePath: string): Record<string, unknown> {
  try {
    const text = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(text);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

export function loadConfig(
  argvFlags: Record<string, FlagValue>,
  cwd: string = process.cwd()
): ResolvedConfig {
  const env = loadEnv();
  const rc = loadJsonConfig(join(cwd, '.session2mdrc.json'));
  const homeConfig = loadJsonConfig(join(homedir(), '.config', 'session2md', 'config.json'));

  const raw: Record<string, unknown> = { ...DEFAULTS } as unknown as Record<string, unknown>;
  for (const key of Object.keys(DEFAULTS)) {
    const sources: Array<unknown> = [argvFlags[key], env[key], rc[key], homeConfig[key]];
    const value = sources.find((v) => v !== undefined);
    raw[key] = coerce(key, value ?? (DEFAULTS as unknown as Record<string, unknown>)[key]);
  }
  if (!['auto', 'claude', 'codex', 'gemini', 'opencode', 'cursor'].includes(String(raw.from))) {
    throw new UsageError(`Unknown tool: ${String(raw.from)}`);
  }
  if (debugEnabled()) raw.debug = true;
  raw.explicitOut = typeof argvFlags.out === 'string';
  return raw as unknown as ResolvedConfig;
}

export function debugEnabled(): boolean {
  return (process.env.DEBUG ?? '').split(/[ ,]+/).includes('session2md');
}
