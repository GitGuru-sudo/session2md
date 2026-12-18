import { open, readFile, unlink, lstat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { readFileSync, unlinkSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { errorCode, mapFsError, registerExitCleanup } from './io.js';
import { Session2mdError } from './errors.js';

async function createLock(path: string): Promise<Awaited<ReturnType<typeof open>>> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await open(path, 'wx', 0o600);
    } catch (error) {
      // Windows can deny opens while a deleted file still has outstanding handles.
      if (
        process.platform !== 'win32' ||
        !['EACCES', 'EPERM'].includes(errorCode(error) ?? '') ||
        attempt >= 5
      )
        throw error;
      await setTimeout(10);
    }
  }
}

export async function withFileLock<T>(path: string, action: () => Promise<T>): Promise<T> {
  const token = randomUUID();
  const busy = (): Session2mdError => new Session2mdError(1, `Another export is using ${path}`);
  const acquire = async (): Promise<void> => {
    const handle = await createLock(path);
    try {
      await handle.writeFile(JSON.stringify({ pid: process.pid, timestamp: Date.now(), token }));
    } catch (error) {
      await handle.close();
      await unlink(path).catch(() => {});
      throw error;
    }
    await handle.close();
  };
  try {
    await acquire();
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') mapFsError(error, path);
    // Serialize stale-lock recovery so one contender cannot delete another's new lock.
    const reapPath = `${path}.reap`;
    const reaper = await createLock(reapPath).catch((err: unknown) => {
      if (errorCode(err) === 'EEXIST') throw busy();
      mapFsError(err, reapPath);
    });
    const unregisterReaper = registerExitCleanup(() => {
      try {
        unlinkSync(reapPath);
      } catch {
        /* Already removed. */
      }
    });
    try {
      let stale = false;
      try {
        const stat = await lstat(path);
        if (!stat.isFile() || stat.isSymbolicLink()) throw busy();
        const text = await readFile(path, 'utf8');
        let pid: unknown;
        try {
          pid = (JSON.parse(text) as { pid?: unknown }).pid;
        } catch {
          /* A crashed writer may leave an empty lock. */
        }
        if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
          try {
            process.kill(pid, 0);
          } catch (err) {
            stale = errorCode(err) === 'ESRCH';
          }
        } else stale = Date.now() - stat.mtimeMs > 5 * 60 * 1000;
        if (!stale) throw busy();
        await unlink(path);
      } catch (err) {
        if (errorCode(err) !== 'ENOENT') throw err;
      }
      try {
        await acquire();
      } catch (err) {
        if (errorCode(err) === 'EEXIST') throw busy();
        mapFsError(err, path);
      }
    } finally {
      unregisterReaper();
      await reaper.close();
      await unlink(reapPath).catch(() => {});
    }
  }
  const unregister = registerExitCleanup(() => {
    try {
      const data = JSON.parse(readFileSync(path, 'utf8')) as { token?: unknown };
      if (data.token === token) unlinkSync(path);
    } catch {
      /* Cleanup must not throw during shutdown. */
    }
  });
  try {
    return await action();
  } finally {
    unregister();
    try {
      const data = JSON.parse(await readFile(path, 'utf8')) as { token?: unknown };
      if (data.token === token) await unlink(path);
    } catch {
      /* The lock may have already been removed. */
    }
  }
}
