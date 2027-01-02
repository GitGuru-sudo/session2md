import { lstat, realpath, readFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { errorCode, isWithin, streamLines, validateOutput } from './io.js';
import { UsageError } from './errors.js';
import type { ToolId } from './types.js';

export interface IndexedSession {
  id: string;
  tool: ToolId;
  title: string;
  cwd: string;
  startedAt: string;
  messageCount: number;
  sourcePath: string;
  mtime: number;
  size: number;
  exportPath: string;
  redactionRulesHash?: string;
}

export interface SearchMatch {
  file: string;
  line: number;
  snippet: string;
  before?: Array<{ line: number; text: string }>;
  after?: Array<{ line: number; text: string }>;
}

export function sessionIndexPath(cwd: string, out?: string): string {
  return out === undefined
    ? resolve(cwd, '.session2md', 'index.json')
    : resolve(cwd, out, 'index.json');
}

function isIndexedSession(value: unknown): value is IndexedSession {
  if (value === null || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === 'string' &&
    typeof entry.tool === 'string' &&
    typeof entry.title === 'string' &&
    typeof entry.cwd === 'string' &&
    typeof entry.startedAt === 'string' &&
    Number.isSafeInteger(entry.messageCount) &&
    Number.isFinite(entry.mtime) &&
    Number.isFinite(entry.size) &&
    typeof entry.sourcePath === 'string' &&
    typeof entry.exportPath === 'string' &&
    (entry.redactionRulesHash === undefined || typeof entry.redactionRulesHash === 'string')
  );
}

export async function readSessionIndex(
  indexPath: string,
  cwd: string,
  explicitOut = false
): Promise<{ sessions: IndexedSession[]; corrupt: boolean }> {
  let stat;
  try {
    stat = await lstat(indexPath);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { sessions: [], corrupt: false };
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    await validateOutput(indexPath, { cwd, explicitOut, force: true });
    return { sessions: [], corrupt: true };
  }
  await validateOutput(indexPath, { cwd, explicitOut, force: true });
  try {
    const parsed: unknown = JSON.parse(await readFile(indexPath, 'utf8'));
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      !Array.isArray((parsed as { sessions?: unknown }).sessions) ||
      !(parsed as { sessions: unknown[] }).sessions.every(isIndexedSession)
    )
      return { sessions: [], corrupt: true };
    return { sessions: (parsed as { sessions: IndexedSession[] }).sessions, corrupt: false };
  } catch (error) {
    if (error instanceof SyntaxError) return { sessions: [], corrupt: true };
    throw error;
  }
}

export async function readExportMetadata(path: string): Promise<{
  title: string;
  startedAt?: string;
}> {
  let title = '';
  let inUser = false;
  let startedAt: string | undefined;
  for await (const line of streamLines(path)) {
    if (line.startsWith('date: ')) {
      try {
        const value: unknown = JSON.parse(line.slice('date: '.length));
        if (typeof value === 'string') startedAt = value;
      } catch {
        startedAt = undefined;
      }
    }
    if (line === '## User') {
      inUser = true;
      continue;
    }
    if (inUser && line.startsWith('## ')) break;
    if (inUser) title += `${title.length === 0 ? '' : ' '}${line}`;
  }
  return { title: title.replace(/\s+/g, ' ').trim().slice(0, 80), startedAt };
}

export async function searchIndexedSessions(
  sessions: IndexedSession[],
  query: string,
  from: ToolId | 'auto' = 'auto',
  indexPath?: string,
  options: { regex?: boolean; context?: number } = {}
): Promise<SearchMatch[]> {
  let matcher: RegExp | undefined;
  if (options.regex === true) {
    try {
      matcher = new RegExp(query, 'i');
    } catch {
      throw new UsageError('Invalid --regex expression');
    }
  }
  const needle = query.toLocaleLowerCase();
  if (needle.length === 0) return [];
  const context = options.context ?? 0;
  if (!Number.isSafeInteger(context) || context < 0 || context > 10)
    throw new UsageError('--context must be an integer from 0 to 10');
  const root =
    indexPath === undefined || sessions.length === 0
      ? undefined
      : await realpath(dirname(indexPath));
  const matches: SearchMatch[] = [];
  for (const session of sessions) {
    if (extname(session.exportPath).toLowerCase() !== '.md') continue;
    if (from !== 'auto' && session.tool !== from) continue;
    let stat;
    try {
      stat = await lstat(session.exportPath);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      if (root !== undefined && !isWithin(root, await realpath(session.exportPath))) continue;
    } catch (error) {
      if (errorCode(error) === 'ENOENT') continue;
      throw error;
    }
    const lines: string[] = [];
    for await (const line of streamLines(session.exportPath)) lines.push(line);
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index] ?? '';
      if (matcher === undefined ? !line.toLocaleLowerCase().includes(needle) : !matcher.test(line))
        continue;
      const match: SearchMatch = {
        file: session.exportPath,
        line: index + 1,
        snippet: line.replace(/\s+/g, ' ').trim().slice(0, 160),
      };
      if (context > 0) {
        match.before = lines.slice(Math.max(0, index - context), index).map((text, offset) => ({
          line: Math.max(0, index - context) + offset + 1,
          text: text.replace(/\s+/g, ' ').trim().slice(0, 160),
        }));
        match.after = lines.slice(index + 1, index + context + 1).map((text, offset) => ({
          line: index + offset + 2,
          text: text.replace(/\s+/g, ' ').trim().slice(0, 160),
        }));
      }
      matches.push(match);
    }
  }
  return matches;
}
