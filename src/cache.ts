import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { mkdir, readFile, unlink, open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { writeFileAtomic, errorCode } from './io.js';
import { withFileLock } from './lock.js';
import { Session2mdError } from './errors.js';

const pendingWrites = new Map<string, Promise<void>>();

export interface CacheEntry {
  path: string;
  mtimeMs: number;
  size: number;
  messageCount: number;
  title?: string;
  offset?: number;
  tailHash?: string;
  outPath?: string;
  outHash?: string;
  redact?: boolean;
  schemaVersion?: number;
  skipped?: number;
  unparseable?: number;
  redactedCount?: number;
  lastMessageHash?: string;
  toc?: boolean;
  redactionRulesHash?: string;
}

function isEntry(value: unknown): value is CacheEntry {
  if (value === null || typeof value !== 'object') return false;
  const e = value as Record<string, unknown>;
  return (
    typeof e.path === 'string' &&
    (e.redactionRulesHash === undefined || typeof e.redactionRulesHash === 'string') &&
    ['mtimeMs', 'size', 'messageCount'].every(
      (key) => typeof e[key] === 'number' && Number.isFinite(e[key]) && Number(e[key]) >= 0
    )
  );
}

export function cacheDir(): string {
  const root =
    process.platform === 'win32'
      ? (process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'))
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Caches')
        : (process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'));
  return join(root, 'session2md');
}

export function hash(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex');
}

export async function hashFile(path: string): Promise<string> {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk as Buffer);
  return digest.digest('hex');
}

/** Hash the bytes immediately BEFORE the offset, never the newly appended tail. */
export async function tailHash(path: string, offset: number): Promise<string> {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(offset, 4096));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset - buffer.length);
    if (bytesRead !== buffer.length) return '';
    return hash(buffer);
  } finally {
    await handle.close();
  }
}

export class SessionCache {
  readonly file: string;
  constructor(directory = cacheDir()) {
    this.file = join(directory, 'index.json');
  }

  private async entries(): Promise<CacheEntry[]> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.file, 'utf8'));
      return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
    } catch {
      return [];
    }
  }

  async find(path: string, outPath?: string): Promise<CacheEntry | null> {
    return (
      (await this.entries()).find((entry) => entry.path === path && entry.outPath === outPath) ??
      null
    );
  }

  async get(
    path: string,
    mtimeMs: number,
    size: number,
    outPath?: string
  ): Promise<CacheEntry | null> {
    const entry = await this.find(path, outPath);
    return entry?.mtimeMs === mtimeMs && entry.size === size ? entry : null;
  }

  private async locked<T>(action: () => Promise<T>): Promise<T> {
    const key = resolve(this.file);
    const previous = pendingWrites.get(key);
    let release!: () => void;
    const pending = new Promise<void>((done) => {
      release = done;
    });
    pendingWrites.set(key, pending);
    await previous;
    try {
      await mkdir(dirname(this.file), { recursive: true });
      for (let attempt = 0; ; attempt++) {
        try {
          return await withFileLock(`${this.file}.lock`, action);
        } catch (error) {
          if (!(error instanceof Session2mdError) || error.exitCode !== 1 || attempt >= 50)
            throw error;
          await setTimeout(10);
        }
      }
    } finally {
      release();
      if (pendingWrites.get(key) === pending) pendingWrites.delete(key);
    }
  }

  async set(entry: CacheEntry): Promise<void> {
    if (!isEntry(entry)) throw new TypeError('Invalid cache entry');
    await this.locked(async () => {
      const entries = (await this.entries()).filter(
        (e) => e.path !== entry.path || e.outPath !== entry.outPath
      );
      entries.push(entry);
      await writeFileAtomic(this.file, JSON.stringify(entries.slice(-500)));
    });
  }

  async clear(): Promise<void> {
    await this.locked(async () => {
      await unlink(this.file).catch((error: unknown) => {
        if (errorCode(error) !== 'ENOENT') throw error;
      });
    });
  }
}
