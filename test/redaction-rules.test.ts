import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadConfig } from '../dist/config.js';
import { run } from '../dist/cli.js';
import { exportSession } from '../dist/index.js';
import { isolatedTemp, isolateTests } from './helpers.ts';

isolateTests();
const rule = { name: 'internal-id', pattern: 'ACME-[0-9]{6}', flags: 'g' };

async function projectFixture(): Promise<{ cwd: string; source: string }> {
  const cwd = await isolatedTemp(join(tmpdir(), 's2m-rules-'));
  const home = join(cwd, '.claude');
  const project = join(home, 'projects', cwd.replace(/[^a-zA-Z0-9-]/g, '-'));
  await mkdir(project, { recursive: true });
  const source = join(project, 'session.jsonl');
  await writeFile(
    source,
    `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'case ACME-123456' } })}\n`
  );
  process.env.CLAUDE_CONFIG_DIR = home;
  return { cwd, source };
}

test('custom redaction rules validate and name invalid regex and length errors', async () => {
  const cwd = await isolatedTemp(join(tmpdir(), 's2m-rules-config-'));
  await writeFile(join(cwd, '.session2mdrc.json'), JSON.stringify({ redact: { rules: [rule] } }));
  assert.deepEqual(loadConfig({}, cwd).redactionRules, [rule]);
  await writeFile(
    join(cwd, '.session2mdrc.json'),
    JSON.stringify({ redact: { rules: [{ ...rule, pattern: '[' }] } })
  );
  assert.throws(() => loadConfig({}, cwd), /internal-id.*does not compile/);
  await writeFile(
    join(cwd, '.session2mdrc.json'),
    JSON.stringify({ redact: { rules: [{ ...rule, pattern: 'a'.repeat(301) }] } })
  );
  assert.throws(() => loadConfig({}, cwd), /internal-id.*at most 300/);
  await writeFile(
    join(cwd, '.session2mdrc.json'),
    JSON.stringify({ redact: { rules: [{ name: 'jwt', pattern: 'x' }] } })
  );
  assert.throws(() => loadConfig({}, cwd), /jwt.*reserved/);
});

test('custom rules are additive, rebuild cached exports when changed and appear in redaction report', async () => {
  const fixture = await projectFixture();
  const previous = process.cwd();
  const logs: string[] = [];
  const errors: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args: unknown[]) => logs.push(String(args[0]));
  console.error = (...args: unknown[]) => errors.push(String(args[0]));
  try {
    process.chdir(fixture.cwd);
    const builtInToken = 'ghp_' + 'abcdefghijklmnopqrstuvwx1234567890';
    await writeFile(
      fixture.source,
      `${JSON.stringify({ type: 'user', message: { role: 'user', content: `ACME-123456 ${builtInToken}` } })}\n`
    );
    let result = await exportSession({ cwd: fixture.cwd, from: 'claude', redactionRules: [] });
    assert.ok((await readFile(result.outPath, 'utf8')).includes('ghp_[REDACTED]'));
    result = await exportSession({ cwd: fixture.cwd, from: 'claude', redactionRules: [rule] });
    assert.equal(result.cached, false);
    assert.ok((await readFile(result.outPath, 'utf8')).includes('[REDACTED:internal-id]'));
    assert.ok(!(await readFile(result.outPath, 'utf8')).includes(builtInToken));
    result = await exportSession({ cwd: fixture.cwd, from: 'claude', redactionRules: [rule] });
    assert.equal(result.cached, true);
    await writeFile(
      join(fixture.cwd, '.session2mdrc.json'),
      JSON.stringify({ redact: { rules: [rule] } })
    );
    errors.length = 0;
    assert.equal(await run(['node', 'cli', '--from', 'claude', '--redact-report']), 0);
    assert.match(errors.join('\n'), /Redacted internal-id: 1/);
  } finally {
    console.log = originalLog;
    console.error = originalError;
    process.chdir(previous);
  }
});

test('custom rules apply to archives and audit without revealing matched text', async () => {
  const fixture = await projectFixture();
  const previous = process.cwd();
  const logs: string[] = [];
  const errors: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args: unknown[]) => logs.push(String(args[0]));
  console.error = (...args: unknown[]) => errors.push(String(args[0]));
  try {
    process.chdir(fixture.cwd);
    await writeFile(
      join(fixture.cwd, '.session2mdrc.json'),
      JSON.stringify({ redact: { rules: [rule] } })
    );
    assert.equal(await run(['node', 'cli', 'archive', '--from', 'claude', '--redact-report']), 0);
    assert.match(errors.join('\n'), /Redacted internal-id: 1/);
    const root = join(fixture.cwd, '.session2md', 'archive');
    const { readdir } = await import('node:fs/promises');
    const exportName = (await readdir(root)).find(
      (name) => name.endsWith('.md') && name !== 'index.md'
    );
    if (exportName === undefined) assert.fail('archive export was not created');
    assert.match(await readFile(join(root, exportName), 'utf8'), /\[REDACTED:internal-id\]/);
    logs.length = 0;
    assert.equal(await run(['node', 'cli', 'audit', fixture.source, '--json']), 6);
    assert.doesNotMatch(logs.join('\n'), /ACME-123456/);
    assert.match(logs.join('\n'), /internal-id/);
  } finally {
    console.log = originalLog;
    console.error = originalError;
    process.chdir(previous);
  }
});
