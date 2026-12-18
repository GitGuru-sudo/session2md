#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { exportSession } from './index.js';
import { loadConfig } from './config.js';
import { logHookError } from './hook-log.js';
import { cleanupTempFiles } from './io.js';
import { UsageError } from './errors.js';

async function stdinPayload(): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const data of process.stdin) {
    const chunk = data as Buffer;
    size += chunk.length;
    if (size > 1024 * 1024) throw new UsageError('Hook input exceeds 1 MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function previousNotify(command: string[], payload: string): Promise<void> {
  await new Promise<void>((resolve) => {
    const child = spawn(command[0], [...command.slice(1), payload], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 2000,
    });
    child.once('error', (error) => {
      void logHookError(error);
      resolve();
    });
    child.once('exit', (code) => {
      if (code !== 0) void logHookError(`Previous Codex notifier exited ${String(code)}`);
      resolve();
    });
  });
}

/** Installed hooks run without stdout, honor the event cwd, and always succeed. */
export async function runHook(args: string[], input?: string): Promise<number> {
  try {
    const tool = args[0];
    if (tool !== 'claude' && tool !== 'codex') throw new UsageError('Unknown hook tool');
    const previousFlag = args.indexOf('--previous');
    const raw = input ?? (tool === 'claude' ? await stdinPayload() : (args.at(-1) ?? ''));
    const event: unknown = JSON.parse(raw);
    if (event === null || typeof event !== 'object' || Array.isArray(event))
      throw new UsageError('Expected a hook event object');
    const payload = event as Record<string, unknown>;
    if (tool === 'codex' && payload.type !== 'agent-turn-complete') return 0;
    if (typeof payload.cwd !== 'string' || payload.cwd.length === 0)
      throw new UsageError('Hook event has no working directory');
    let previous: string[] = [];
    if (previousFlag !== -1) {
      const value: unknown = JSON.parse(args[previousFlag + 1]);
      if (!Array.isArray(value) || !value.every((item: unknown) => typeof item === 'string'))
        throw new UsageError('Invalid previous notifier command');
      previous = value as string[];
    }
    const config = loadConfig({ from: tool, hook: true, quiet: true }, payload.cwd);
    await Promise.all([
      exportSession({ ...config, cwd: payload.cwd, redact: !config.noRedact })
        .then(async (result) => {
          for (const warning of result.warnings) await logHookError(warning);
        })
        .catch(logHookError),
      previous.length === 0 ? Promise.resolve() : previousNotify(previous, raw),
    ]);
  } catch (error) {
    await logHookError(error);
  }
  return 0;
}

function isMain(): boolean {
  try {
    return (
      process.argv[1] !== undefined &&
      realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isMain()) {
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
      cleanupTempFiles();
      process.exit(0);
    });
  process.once('exit', cleanupTempFiles);
  void runHook(process.argv.slice(2)).then(() => {
    process.exitCode = 0;
  });
}
