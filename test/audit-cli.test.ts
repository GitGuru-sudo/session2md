import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { run } from '../dist/cli.js';
import { isolatedTemp, isolateTests } from './helpers.ts';

isolateTests();

test('audit scans supported files recursively and JSON never includes a matched token', async () => {
  const root = await isolatedTemp(join(tmpdir(), 's2m-audit-'));
  const nested = join(root, 'nested');
  await mkdir(nested);
  const secret = 'ghp_' + 'abcdefghijklmnopqrstuvwx1234567890';
  await writeFile(join(nested, 'found.txt'), `first\n${secret}\n`);
  await writeFile(join(root, 'ignored.bin'), secret);
  const original = process.cwd();
  const logs: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => logs.push(String(args[0]));
  try {
    process.chdir(root);
    assert.equal(await run(['node', 'cli', 'audit', '.', '--json']), 6);
    const json = logs.join('\n');
    assert.doesNotMatch(json, new RegExp(secret));
    const report = JSON.parse(json) as {
      findings: Array<{ line: number; rule: string; matchLength: number }>;
    };
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0]?.line, 2);
    assert.equal(report.findings[0]?.rule, 'github-ghp');
    assert.equal(report.findings[0]?.matchLength, secret.length);
  } finally {
    console.log = originalLog;
    process.chdir(original);
  }
});

test('audit clean file exits 0; symlink and oversized file are skipped with warnings', async () => {
  const root = await isolatedTemp(join(tmpdir(), 's2m-audit-skip-'));
  await writeFile(join(root, 'clean.md'), 'ordinary text\n');
  const target = await isolatedTemp(join(tmpdir(), 's2m-audit-target-'));
  await writeFile(join(target, 'secret.txt'), 'ghp_' + 'abcdefghijklmnopqrstuvwx1234567890');
  await symlink(target, join(root, 'linked'), 'junction');
  await writeFile(join(root, 'big.txt'), 'x'.repeat(8 * 1024 * 1024 + 1));
  const original = process.cwd();
  const logs: string[] = [];
  const errors: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args: unknown[]) => logs.push(String(args[0]));
  console.error = (...args: unknown[]) => errors.push(String(args[0]));
  try {
    process.chdir(root);
    assert.equal(await run(['node', 'cli', 'audit', 'clean.md']), 0);
    assert.equal(await run(['node', 'cli', 'audit', '.', '--json']), 0);
    const report = JSON.parse(logs.at(-1) ?? '{}') as { findings: unknown[]; warnings: string[] };
    assert.equal(report.findings.length, 0);
    assert.equal(report.warnings.length, 2);
    assert.match(report.warnings.join(' '), /symlink/);
    assert.match(report.warnings.join(' '), /8 MB/);
  } finally {
    console.log = originalLog;
    console.error = originalError;
    process.chdir(original);
  }
});

test('audit bad usage exits 2', async () => {
  assert.equal(await run(['node', 'cli', 'audit']), 2);
  assert.equal(await run(['node', 'cli', 'audit', 'missing-path']), 2);
});
