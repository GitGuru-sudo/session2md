import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { isolatedTemp, isolateTests } from './helpers.ts';
import { claudeAdapter } from '../dist/adapters/claude.js';
import { codexAdapter } from '../dist/adapters/codex.js';
import { exportSession } from '../dist/index.js';

isolateTests();
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

test('seeded Claude fuzz tolerates invalid JSON, unknown events, NUL bytes and broken records', async () => {
  const root = await isolatedTemp(join(tmpdir(), 's2m-fuzz-'));
  const path = join(root, 'fuzz.jsonl');
  const next = random(42);
  const choices = [
    'not json',
    '\0binary',
    '',
    '{}',
    'null',
    '[]',
    '{"type":"assistant"}',
    '{"type":"progress"}',
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'valid 🙂' } }),
  ];
  await writeFile(
    path,
    Array.from({ length: 1500 }, () => choices[Math.floor(next() * choices.length)]).join('\n') +
      '\n{"partial":'
  );
  const result = await claudeAdapter.read({ path, tool: 'claude', size: 0, mtimeMs: 0 });
  assert.ok(result.messages.length > 100);
  assert.ok(result.unparseable > 500);
  assert.ok(result.skipped > 100);
  assert.equal(result.messages.length + result.unparseable + result.skipped, 1500);
});

test('seeded Codex byte mutations remain recoverable and preserve later valid events', async () => {
  const root = await isolatedTemp(join(tmpdir(), 's2m-fuzz-codex-'));
  const path = join(root, 'fuzz.jsonl');
  const event = JSON.stringify({
    type: 'response_item',
    payload: {
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'intact' }],
    },
  });
  const data = Buffer.from(Array.from({ length: 500 }, () => event).join('\n') + '\n');
  const next = random(123);
  for (let i = 0; i < 1000; i++) data[Math.floor(next() * data.length)] = Math.floor(next() * 256);
  await writeFile(path, Buffer.concat([data, Buffer.from('\n' + event + '\n')]));
  const result = await codexAdapter.read({ path, tool: 'codex', size: 0, mtimeMs: 0 });
  assert.ok(result.unparseable > 0);
  assert.equal(result.messages.at(-1)?.text, 'intact');
});

test('fuzzed sessions export with redaction on and off without losing valid messages', async () => {
  const cwd = await isolatedTemp(join(tmpdir(), 's2m-fuzz-export-'));
  const root = join(cwd, '.claude');
  const project = join(root, 'projects', cwd.replace(/[^a-zA-Z0-9-]/g, '-'));
  await mkdir(project, { recursive: true });
  const secret = 'sk-proj-1234567890abcdef';
  const line = JSON.stringify({ type: 'user', message: { role: 'user', content: secret } }) + '\n';
  await writeFile(join(project, 'fuzz.jsonl'), line + 'not json\n{}\n\0\n' + line);
  process.env.CLAUDE_CONFIG_DIR = root;
  const redacted = await exportSession({ cwd, noCache: true, out: 'redacted.md' });
  const raw = await exportSession({ cwd, noCache: true, redact: false, out: 'raw.md' });
  assert.equal(redacted.messageCount, 1);
  assert.equal(raw.messageCount, 1);
  assert.equal(redacted.unparseableLines, 2);
  assert.ok(redacted.redactedCount > 0);
  assert.equal(raw.redactedCount, 0);
});
