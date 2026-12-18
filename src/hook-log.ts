import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { cacheDir } from './cache.js';
import { redactPatterns } from './core/redact.js';
import { errorCode } from './io.js';
import { withFileLock } from './lock.js';

export const MAX_HOOK_LOG_BYTES = 64 * 1024;
export function hookLogPath(): string {
  return join(cacheDir(), 'hook.log');
}

/** A hook must remain successful even when diagnostics cannot be saved. */
export async function logHookError(error: unknown): Promise<void> {
  try {
    await mkdir(cacheDir(), { recursive: true });
    const path = hookLogPath();
    await withFileLock(`${path}.lock`, async () => {
      const stat = await lstat(path).catch((err: unknown) => {
        if (errorCode(err) !== 'ENOENT') throw err;
        return undefined;
      });
      if (stat !== undefined && (!stat.isFile() || stat.isSymbolicLink())) return;
      const message = redactPatterns(error instanceof Error ? error.message : String(error)).text;
      const line = `${new Date().toISOString()} ${message.replace(/[\r\n]/g, ' ').slice(0, 4096)}\n`;
      if ((stat?.size ?? 0) + Buffer.byteLength(line) > MAX_HOOK_LOG_BYTES) {
        await unlink(`${path}.1`).catch(() => {});
        await rename(path, `${path}.1`);
      }
      const handle = await open(path, 'a', 0o600);
      try {
        await handle.appendFile(line, 'utf8');
      } finally {
        await handle.close();
      }
    });
  } catch {
    // Logging must never break the host tool, including during lock contention.
  }
}

export async function lastHookLogLines(): Promise<string[]> {
  try {
    const path = hookLogPath();
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink()) return [];
    const handle = await open(path, 'r');
    try {
      const length = Math.min(stat.size, 8192);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, stat.size - length);
      const lines = buffer.subarray(0, bytesRead).toString('utf8').trimEnd().split('\n');
      if (stat.size > length) lines.shift();
      return lines.slice(-10).filter((line) => line.length > 0);
    } finally {
      await handle.close();
    }
  } catch {
    return [];
  }
}
