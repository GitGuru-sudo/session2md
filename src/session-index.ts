import { lstat, realpath, readFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { errorCode, isWithin, streamLines, validateOutput } from './io.js';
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
    typeof entry.exportPath === 'string'
    && (entry.redactionRulesHash === undefined || typeof entry.redactionRulesHash === 'string')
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
  indexPath?: string
): Promise<SearchMatch[]> {
  const needle = query.toLocaleLowerCase();
  if (needle.length === 0) return [];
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
    let lineNumber = 0;
    for await (const line of streamLines(session.exportPath)) {
      lineNumber++;
      if (!line.toLocaleLowerCase().includes(needle)) continue;
      matches.push({
        file: session.exportPath,
        line: lineNumber,
        snippet: line.replace(/\s+/g, ' ').trim().slice(0, 160),
      });
    }
  }
  return matches;
}
