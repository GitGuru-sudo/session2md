import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ResolvedConfig } from './types.js';
import { UsageError } from './errors.js';
import { REDACTION_PATTERNS } from './core/redact.js';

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
  redactionRules: [],
  redactReport: false,
  regex: false,
  context: undefined,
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
  const redact = rc.redact;
  const rules =
    redact === undefined
      ? []
      : redact !== null && typeof redact === 'object' && !Array.isArray(redact)
        ? (redact as Record<string, unknown>).rules
        : undefined;
  if (redact !== undefined && rules === undefined)
    throw new UsageError('Invalid redaction rule (redact): rules must be an array');
  if (rules !== undefined && !Array.isArray(rules))
    throw new UsageError('Invalid redaction rule (redact): rules must be an array');
  const validatedRules = (rules ?? []).map((value: unknown, index: number) => {
    const rule =
      value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
    const name = typeof rule.name === 'string' ? rule.name : '';
    const label = name || `rule-${index + 1}`;
    if (!/^[A-Za-z0-9-]{1,40}$/.test(name))
      throw new UsageError(
        `Invalid redaction rule "${label}": name must use 1-40 letters, digits, or dashes`
      );
    if (REDACTION_PATTERNS.some((builtIn) => builtIn.name === name))
      throw new UsageError(`Invalid redaction rule "${name}": built-in rule names are reserved`);
    if (typeof rule.pattern !== 'string' || rule.pattern.length > 300)
      throw new UsageError(
        `Invalid redaction rule "${name}": pattern is required and must be at most 300 characters`
      );
    const flags = rule.flags === undefined ? 'g' : rule.flags;
    if (typeof flags !== 'string' || /[^gi]/.test(flags) || new Set(flags).size !== flags.length)
      throw new UsageError(`Invalid redaction rule "${name}": flags may contain only g and i`);
    const normalizedFlags = flags.includes('g') ? flags : `${flags}g`;
    try {
      new RegExp(rule.pattern, normalizedFlags);
    } catch {
      throw new UsageError(`Invalid redaction rule "${name}": pattern does not compile`);
    }
    return { name, pattern: rule.pattern, flags: normalizedFlags };
  });
  raw.redactionRules = validatedRules;
  if (raw.context !== undefined) {
    const context = Number(raw.context);
    if (!Number.isSafeInteger(context) || context < 0 || context > 10)
      throw new UsageError('--context must be an integer from 0 to 10');
    raw.context = context;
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
