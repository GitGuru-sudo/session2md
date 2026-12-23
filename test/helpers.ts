import { beforeEach, afterEach } from 'node:test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const roots: string[] = [];
export async function isolatedTemp(prefix: string): Promise<string> {
  const root = await realpath(await mkdtemp(prefix));
  roots.push(root);
  return root;
}

async function removeTempRoot(root: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(root, { recursive: true, force: true });
      return;
    } catch (error) {
      if (
        process.platform !== 'win32' ||
        error === null ||
        typeof error !== 'object' ||
        !('code' in error) ||
        error.code !== 'EBUSY' ||
        attempt >= 19
      )
        throw error;
      await sleep(50);
    }
  }
}

/** Each file runs in its own test process; hooks also isolate tests within it. */
export function isolateTests(): void {
  let env: NodeJS.ProcessEnv;
  let cwd: string;
  beforeEach(async () => {
    env = { ...process.env };
    cwd = process.cwd();
    for (const key of Object.keys(process.env))
      if (key.startsWith('SESSION2MD_') || key === 'DEBUG') delete process.env[key];
    const root = await isolatedTemp(join(tmpdir(), 'session2md-test-'));
    process.env.HOME = root;
    process.env.USERPROFILE = root;
    for (const key of [
      'LOCALAPPDATA',
      'XDG_CACHE_HOME',
      'XDG_DATA_HOME',
      'CLAUDE_CONFIG_DIR',
      'CODEX_HOME',
      'GEMINI_CLI_HOME',
    ])
      process.env[key] = join(root, key);
  });
  afterEach(async () => {
    process.chdir(cwd);
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    for (const root of roots.splice(0)) await removeTempRoot(root);
  });
}
