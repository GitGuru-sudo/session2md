import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { exportSessions } from './index.js';
import { errorCode, validateOutput, writeFileAtomic } from './io.js';
import { SessionNotFoundError, UsageError } from './errors.js';
import { withFileLock } from './lock.js';
import type { RedactionRule, ToolId } from './types.js';

export interface ArchiveEntry {
  id: string;
  tool: ToolId;
  cwd: string;
  startedAt: string;
  messageCount: number;
  sourcePath: string;
  sourceMtime: number;
  exportPath: string;
  sha256: string;
  archivedAt: string;
  sourceMissing: boolean;
}

export interface ArchiveVerifyResult {
  clean: boolean;
  missing: string[];
  modified: string[];
  extra: string[];
}

function digest(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

async function readManifest(path: string): Promise<ArchiveEntry[]> {
  try {
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (
      value === null ||
      typeof value !== 'object' ||
      !Array.isArray((value as { sessions?: unknown }).sessions)
    )
      throw new UsageError(`Invalid archive manifest: ${path}`);
    return (value as { sessions: ArchiveEntry[] }).sessions;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    throw error;
  }
}

export async function archiveSessions(options: {
  cwd: string;
  out?: string;
  from?: ToolId | 'auto';
  since?: string;
  explicitOut?: boolean;
  redactionRules?: RedactionRule[];
}): Promise<ArchiveEntry[]> {
  const directory = options.out ?? '.session2md/archive';
  const root = await validateOutput(directory, {
    cwd: options.cwd,
    explicitOut: options.explicitOut,
    directory: true,
    mkdir: true,
  });
  const manifestPath = join(root, 'manifest.json');
  await validateOutput(manifestPath, {
    cwd: options.cwd,
    explicitOut: options.explicitOut,
    mkdir: true,
    force: true,
  });
  return await withFileLock(`${manifestPath}.session2md.lock`, async () => {
    const previous = await readManifest(manifestPath);
    let results;
    try {
      results = await exportSessions({
        cwd: options.cwd,
        out: directory,
        from: options.from,
        since: options.since,
        redact: true,
        redactionRules: options.redactionRules,
        mkdir: true,
        explicitOut: options.explicitOut,
      });
    } catch (error) {
      if (!(error instanceof SessionNotFoundError)) throw error;
      results = { exports: [] };
    }
    const bySource = new Map(previous.map((entry) => [entry.sourcePath, entry]));
    const current = new Set<string>();
    const entries: ArchiveEntry[] = [];
    for (const result of results.exports) {
      const sourcePath = result.session.path;
      current.add(sourcePath);
      const prior = bySource.get(sourcePath);
      const content = await readFile(result.outPath);
      const stat = await lstat(sourcePath);
      entries.push({
        id: prior?.id ?? `${result.tool}:${sourcePath}`,
        tool: result.tool,
        cwd: result.session.cwd ?? options.cwd,
        startedAt: new Date(result.session.startedAt ?? result.session.mtimeMs).toISOString(),
        messageCount: result.messageCount,
        sourcePath,
        sourceMtime: stat.mtimeMs,
        exportPath: basename(result.outPath),
        sha256: digest(content),
        archivedAt: prior?.sha256 === digest(content) ? prior.archivedAt : new Date().toISOString(),
        sourceMissing: false,
      });
    }
    for (const entry of previous) {
      if (current.has(entry.sourcePath)) continue;
      let sourceMissing = false;
      try {
        await lstat(entry.sourcePath);
      } catch (error) {
        if (errorCode(error) === 'ENOENT') sourceMissing = true;
        else throw error;
      }
      entries.push({ ...entry, sourceMissing });
    }
    entries.sort((a, b) => a.sourcePath.localeCompare(b.sourcePath));
    await writeFileAtomic(
      manifestPath,
      `${JSON.stringify({ version: 1, sessions: entries }, null, 2)}\n`
    );
    return entries;
  });
}

export async function verifyArchive(
  cwd: string,
  out = '.session2md/archive',
  explicitOut = false
): Promise<ArchiveVerifyResult> {
  const root = await validateOutput(out, { cwd, explicitOut, directory: true });
  const manifestPath = await validateOutput(join(root, 'manifest.json'), {
    cwd,
    explicitOut,
    force: true,
  });
  const entries = await readManifest(manifestPath);
  const missing: string[] = [];
  try {
    await lstat(manifestPath);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') missing.push('manifest.json');
    else throw error;
  }
  const modified: string[] = [];
  const expected = new Set<string>();
  for (const entry of entries) {
    const path = resolve(root, entry.exportPath);
    expected.add(basename(path));
    try {
      const stat = await lstat(path);
      if (!stat.isFile() || stat.isSymbolicLink() || dirname(path) !== root) {
        modified.push(entry.exportPath);
        continue;
      }
      if (digest(await readFile(path)) !== entry.sha256) modified.push(entry.exportPath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') missing.push(entry.exportPath);
      else throw error;
    }
  }
  const extra: string[] = [];
  for (const name of await readdir(root)) {
    if (['index.md', 'index.json', 'manifest.json'].includes(name) || expected.has(name)) continue;
    const path = join(root, name);
    const stat = await lstat(path);
    if (stat.isSymbolicLink()) continue;
    extra.push(name);
  }
  missing.sort();
  modified.sort();
  extra.sort();
  return { clean: missing.length + modified.length + extra.length === 0, missing, modified, extra };
}
