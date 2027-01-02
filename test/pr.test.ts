import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { run } from '../dist/cli.js';
import { isolatedTemp, isolateTests } from './helpers.ts';

isolateTests();

async function makeProject(events: unknown[]): Promise<string> {
  const cwd = await isolatedTemp(join(tmpdir(), 's2m-pr-'));
  const home = join(cwd, '.claude');
  const project = join(home, 'projects', cwd.replace(/[^a-zA-Z0-9-]/g, '-'));
  await mkdir(project, { recursive: true });
  await writeFile(
    join(project, 'session.jsonl'),
    `${events.map((event) => JSON.stringify(event)).join('\n')}\n`
  );
  process.env.CLAUDE_CONFIG_DIR = home;
  return cwd;
}

function user(text: string): Record<string, unknown> {
  return { type: 'user', message: { role: 'user', content: text } };
}

test('pr prints deterministic redacted prompts, tool counts and exposed file paths', async () => {
  const fakeToken = 'ghp_' + 'abcdefghijklmnopqrstuvwx1234567890';
  const cwd = await makeProject([
    user(`Please review ACME-123456 ${fakeToken}`),
    {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'src/config.ts' } }],
      },
    },
  ]);
  const previous = process.cwd();
  const logs: string[] = [];
  const errors: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args: unknown[]) => logs.push(String(args[0]));
  console.error = (...args: unknown[]) => errors.push(String(args[0]));
  try {
    process.chdir(cwd);
    await writeFile(
      join(cwd, '.session2mdrc.json'),
      JSON.stringify({ redact: { rules: [{ name: 'internal-id', pattern: 'ACME-[0-9]{6}' }] } })
    );
    assert.equal(await run(['node', 'cli', 'pr', '--from', 'claude', '--no-redact']), 0);
    const first = logs.join('\n');
    assert.match(first, /^<!-- session2md -->\n<details>/);
    assert.match(first, /1\. Please review \[REDACTED:internal-id\] ghp_\[REDACTED\]/);
    assert.match(first, /- Read: 1/);
    assert.match(first, /## Files touched\n\n- src\/config\.ts/);
    assert.doesNotMatch(first, new RegExp(fakeToken));
    assert.doesNotMatch(errors.join('\n'), /Files touched omitted/);
    logs.length = 0;
    assert.equal(await run(['node', 'cli', 'pr', '--from', 'claude', '--out', 'pr.md']), 0);
    const file = await readFile(join(cwd, 'pr.md'), 'utf8');
    assert.equal(file, first);
    assert.deepEqual(logs, ['pr.md']);
    assert.equal(await run(['node', 'cli', 'pr', '--from', 'claude', '--out', 'pr.md']), 0);
  } finally {
    console.log = originalLog;
    console.error = originalError;
    process.chdir(previous);
  }
});

test('pr omits files section and reports its omission when calls expose no file path', async () => {
  const cwd = await makeProject([
    user('Do a check'),
    {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm run check' } }],
      },
    },
  ]);
  const previous = process.cwd();
  const logs: string[] = [];
  const errors: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args: unknown[]) => logs.push(String(args[0]));
  console.error = (...args: unknown[]) => errors.push(String(args[0]));
  try {
    process.chdir(cwd);
    assert.equal(await run(['node', 'cli', 'pr', '--from', 'claude']), 0);
    assert.doesNotMatch(logs.join('\n'), /Files touched/);
    assert.match(errors.join('\n'), /Files touched omitted/);
  } finally {
    console.log = originalLog;
    console.error = originalError;
    process.chdir(previous);
  }
});
