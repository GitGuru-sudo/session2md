import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { run } from '../dist/cli.js';
import { isolatedTemp, isolateTests } from './helpers.ts';

isolateTests();

function encoded(path: string): string {
  return path.replace(/[^a-zA-Z0-9-]/g, '-');
}

async function sourceFixture(): Promise<{ cwd: string; source: string; out: string }> {
  const cwd = await isolatedTemp(join(tmpdir(), 's2m-archive-'));
  const root = join(cwd, '.claude');
  const project = join(root, 'projects', encoded(cwd));
  await mkdir(project, { recursive: true });
  const source = join(project, 'session.jsonl');
  await writeFile(
    source,
    `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'hello' } })}\n`
  );
  process.env.CLAUDE_CONFIG_DIR = root;
  return { cwd, source, out: join(cwd, '.session2md', 'archive') };
}

test('archive creates redacted Markdown, skips unchanged files, updates appended source and preserves deleted source export', async () => {
  const fixture = await sourceFixture();
  const previous = process.cwd();
  process.chdir(fixture.cwd);
  try {
    const fakeToken = 'ghp_' + 'abcdefghijklmnopqrstuvwx1234567890';
    await appendFile(
      fixture.source,
      `${JSON.stringify({ type: 'user', message: { role: 'user', content: fakeToken } })}\n`
    );
    assert.equal(await run(['node', 'cli', 'archive', '--from', 'claude']), 0);
    const files = (await readdir(fixture.out)).filter(
      (name) => name.endsWith('.md') && name !== 'index.md'
    );
    assert.equal(files.length, 1);
    const exportPath = join(fixture.out, files[0] ?? '');
    const content = await readFile(exportPath, 'utf8');
    assert.match(content, /^---\ngenerator: session2md/);
    assert.ok(!content.includes(fakeToken));
    const originalStat = await stat(exportPath);
    const manifestPath = join(fixture.out, 'manifest.json');
    let manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      sessions: Array<Record<string, unknown>>;
    };
    assert.equal(manifest.sessions[0]?.sourceMissing, false);
    assert.equal(manifest.sessions[0]?.messageCount, 2);
    assert.equal(await run(['node', 'cli', 'archive', '--from', 'claude']), 0);
    assert.equal((await stat(exportPath)).mtimeMs, originalStat.mtimeMs);
    await appendFile(
      fixture.source,
      `${JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: 'updated' } })}\n`
    );
    assert.equal(await run(['node', 'cli', 'archive', '--from', 'claude']), 0);
    assert.match(await readFile(exportPath, 'utf8'), /updated/);
    await unlink(fixture.source);
    assert.equal(await run(['node', 'cli', 'archive', '--from', 'claude']), 0);
    assert.ok((await readFile(exportPath, 'utf8')).includes('updated'));
    manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      sessions: Array<Record<string, unknown>>;
    };
    assert.equal(manifest.sessions[0]?.sourceMissing, true);
  } finally {
    process.chdir(previous);
  }
});

test('archive verify reports modified, missing and extra files with exit 1; clean archive exits 0', async () => {
  const fixture = await sourceFixture();
  const previous = process.cwd();
  process.chdir(fixture.cwd);
  const logs: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => logs.push(String(args[0]));
  try {
    assert.equal(await run(['node', 'cli', 'archive', '--from', 'claude']), 0);
    assert.equal(await run(['node', 'cli', 'archive', 'verify', '--json']), 0);
    const files = (await readdir(fixture.out)).filter(
      (name) => name.endsWith('.md') && name !== 'index.md'
    );
    const exportPath = join(fixture.out, files[0] ?? '');
    await writeFile(exportPath, 'tampered');
    await writeFile(join(fixture.out, 'extra.md'), 'extra');
    let result = await run(['node', 'cli', 'archive', 'verify', '--json']);
    assert.equal(result, 1);
    let parsed = JSON.parse(logs.at(-1) ?? '{}') as { modified: string[]; extra: string[] };
    assert.equal(parsed.modified.length, 1);
    assert.deepEqual(parsed.extra, ['extra.md']);
    await unlink(exportPath);
    result = await run(['node', 'cli', 'archive', 'verify', '--json']);
    assert.equal(result, 1);
    parsed = JSON.parse(logs.at(-1) ?? '{}') as unknown as { missing: string[] };
    assert.equal(parsed.missing.length, 1);
  } finally {
    console.log = originalLog;
    process.chdir(previous);
  }
});
