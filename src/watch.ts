import { watch as watchDirectory, type FSWatcher } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { registerExitCleanup } from './io.js';
import { exportSession, listSessions } from './index.js';
import { SessionNotFoundError } from './errors.js';
import type { RedactionRule, ToolId } from './types.js';

export interface WatchOptions {
  from: ToolId | 'auto';
  cwd: string;
  out?: string;
  quiet: boolean;
  explicitOut?: boolean;
  redactionRules?: RedactionRule[];
}

interface SelectedSession {
  path: string;
  mtimeMs: number;
  size: number;
}

export async function watchSession(options: WatchOptions): Promise<number> {
  const cwd = resolve(options.cwd);
  let selected: SelectedSession | undefined;
  let directoryWatcher: FSWatcher | undefined;
  let debounce: NodeJS.Timeout | undefined;
  let checking = false;
  let pending = false;
  const log = (message: string): void => {
    if (!options.quiet) console.log(message);
  };
  const reportError = (error: unknown): void => {
    if (error instanceof Error) console.error(error.message);
    else console.error(String(error));
  };
  const check = async (): Promise<void> => {
    if (checking) {
      pending = true;
      return;
    }
    checking = true;
    try {
      do {
        pending = false;
        let newest: SelectedSession;
        try {
          const [session] = await listSessions({ from: options.from, cwd });
          if (session === undefined)
            throw new SessionNotFoundError(`No sessions found for cwd "${cwd}".`);
          newest = { path: session.path, mtimeMs: session.mtimeMs, size: session.size };
        } catch (error) {
          if (selected === undefined) throw error;
          continue;
        }
        const changed =
          selected === undefined ||
          newest.path !== selected.path ||
          newest.mtimeMs !== selected.mtimeMs ||
          newest.size !== selected.size;
        if (!changed) continue;
        const switched = selected !== undefined && newest.path !== selected.path;
        if (switched) log(`Switched to newer session: ${basename(newest.path)}`);
        selected = newest;
        directoryWatcher?.close();
        try {
          directoryWatcher = watchDirectory(dirname(newest.path), () => {
            if (debounce !== undefined) clearTimeout(debounce);
            debounce = setTimeout(() => void check().catch(reportError), 500);
          });
          directoryWatcher.on('error', () => {
            directoryWatcher?.close();
            directoryWatcher = undefined;
          });
        } catch {
          directoryWatcher = undefined;
        }
        const result = await exportSession({
          from: options.from,
          cwd,
          out: options.out ?? 'CONVERSATION.md',
          explicitOut: options.explicitOut,
          redactionRules: options.redactionRules,
        });
        selected = {
          path: result.session.path,
          mtimeMs: result.session.mtimeMs,
          size: result.session.size,
        };
        if (!switched) log(`Updated ${result.outPath}`);
      } while (pending);
    } finally {
      checking = false;
    }
  };
  await check();
  const poll = setInterval(() => void check().catch(reportError), 30_000);
  registerExitCleanup(() => {
    clearInterval(poll);
    directoryWatcher?.close();
    if (debounce !== undefined) clearTimeout(debounce);
  });
  await new Promise<void>(() => undefined);
  return 0;
}
