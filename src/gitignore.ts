import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { errorCode, isWithin, writeFileAtomic } from './io.js';
import { UsageError } from './errors.js';
import { withFileLock } from './lock.js';

async function canonicalPath(target: string): Promise<string> {
  let ancestor = resolve(target);
  for (;;) {
    try {
      return resolve(await realpath(ancestor), relative(ancestor, resolve(target)));
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
      const parent = dirname(ancestor);
      if (parent === ancestor) throw error;
      ancestor = parent;
    }
  }
}

export async function appendGitignore(root: string, paths: string[]): Promise<void> {
  root = await realpath(root);
  paths = await Promise.all(paths.map(canonicalPath));
  const path = join(root, '.gitignore');
  await withFileLock(`${path}.session2md.lock`, async () => {
    let before = '';
    try {
      const stat = await lstat(path);
      if (!stat.isFile() || stat.isSymbolicLink())
        throw new UsageError('Refusing a non-regular .gitignore');
      before = await readFile(path, 'utf8');
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
    }
    const newline = before.includes('\r\n') ? '\r\n' : '\n';
    const existing = new Set(before.split(/\r?\n/));
    const patterns = paths
      .map((target) => {
        if (!isWithin(root, target)) throw new UsageError('Export is outside the Git repository');
        const name = relative(root, target).split(sep).join('/');
        return '/' + name.replace(/([\\!*?\[\]# ])/g, '\\$1');
      })
      .filter((pattern) => !existing.has(pattern));
    if (patterns.length === 0) return;
    await writeFileAtomic(
      path,
      before +
        (before.length > 0 && !before.endsWith('\n') ? newline : '') +
        patterns.join(newline) +
        newline
    );
  });
}

export async function offerGitignore(cwd: string, paths: string[]): Promise<void> {
  if (paths.length === 0 || process.stdin.isTTY !== true || process.stderr.isTTY !== true) return;
  const repo = spawnSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 2000,
  });
  if (repo.status !== 0) return;
  const root = repo.stdout.trim();
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await prompt.question(
      `Append ${paths.length} export path(s) to ${join(root, '.gitignore')}? [y/N] `
    );
    if (/^y(?:es)?$/i.test(answer.trim())) await appendGitignore(root, paths);
  } finally {
    prompt.close();
  }
}
