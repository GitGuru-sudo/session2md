import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { isolatedTemp as mkdtemp, isolateTests } from './helpers.ts';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeAdapter } from '../dist/adapters/claude.js';
import { codexAdapter } from '../dist/adapters/codex.js';
import { geminiAdapter } from '../dist/adapters/gemini.js';
import { opencodeAdapter } from '../dist/adapters/opencode.js';
import { cursorAdapter } from '../dist/adapters/cursor.js';
import { UnsupportedFormatError } from '../dist/errors.js';
import type { SessionRef } from '../dist/types.js';

isolateTests();

async function claudeFixture(dir: string): Promise<string> {
  const projectDir = join(dir, '.claude', 'projects', 'C--Temp--proj');
  await mkdir(projectDir, { recursive: true });
  const file = join(projectDir, 'sess-1.jsonl');
  await writeFile(
    file,
    [
      JSON.stringify({ type: 'mode', mode: 'normal', sessionId: 's' }),
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: 'hello' },
        timestamp: '2026-01-01T00:00:00Z',
      }),
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'hi there' },
            { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'src/a.ts' } },
          ],
        },
        timestamp: '2026-01-01T00:00:01Z',
      }),
      'not json at all',
      JSON.stringify({ type: 'system', message: {} }),
    ].join('\n') + '\n'
  );
  return file;
}

async function codexFixture(root: string, cwd: string): Promise<string> {
  const dir = join(root, 'sessions', '2026', '08', '17');
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'rollout-1.jsonl');
  await writeFile(
    file,
    [
      JSON.stringify({
        timestamp: '2026-08-17T08:05:36.509Z',
        ordinal: 0,
        type: 'session_meta',
        payload: { session_id: 'sid-1', cwd },
      }),
      JSON.stringify({
        timestamp: '2026-08-17T08:05:44.189Z',
        ordinal: 1,
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'user says' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-08-17T08:05:44.189Z',
        ordinal: 2,
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'developer',
          content: [{ type: 'input_text', text: 'dev' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-08-17T08:05:48.556Z',
        ordinal: 3,
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'assistant says' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-08-17T08:06:14.906Z',
        ordinal: 4,
        type: 'custom_tool_call',
        id: 'ctc_1',
        name: 'exec',
        input: 'ls -la',
      }),
      JSON.stringify({
        timestamp: '2026-08-17T08:06:26.655Z',
        ordinal: 5,
        type: 'custom_tool_call_output',
        output: 'done',
      }),
      'broken line',
    ].join('\n') + '\n'
  );
  return file;
}

describe('claude adapter', () => {
  test('detect is false without ~/.claude', () => {
    const orig = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = join(tmpdir(), 'does-not-exist-s2m');
    try {
      assert.ok(!claudeAdapter.detect());
    } finally {
      if (orig !== undefined) process.env.CLAUDE_CONFIG_DIR = orig;
      else delete process.env.CLAUDE_CONFIG_DIR;
    }
  });

  test('reads user/assistant messages and skips unknown lines', async () => {
    const dir = await mkdtemp(join(tmpdir(), 's2m-claude-'));
    const file = await claudeFixture(dir);
    const ref: SessionRef = { tool: 'claude', path: file, mtimeMs: 0, size: 0 };
    const result = await claudeAdapter.read(ref);
    assert.deepStrictEqual(
      result.messages.map((m) => [m.role, m.text]),
      [
        ['user', 'hello'],
        ['assistant', 'hi there'],
      ]
    );
    assert.deepStrictEqual(result.messages[1].toolCalls, [{ name: 'Read', target: 'src/a.ts' }]);
    assert.strictEqual(result.skipped, 2);
    assert.strictEqual(result.unparseable, 1);
  });
});

describe('codex adapter', () => {
  test('reads messages and tool calls, skips developer/output/broken lines', async () => {
    const root = await mkdtemp(join(tmpdir(), 's2m-codex-'));
    const file = await codexFixture(root, 'C:\\Temp\\proj');
    const ref: SessionRef = { tool: 'codex', path: file, mtimeMs: 0, size: 0 };
    const result = await codexAdapter.read(ref);
    assert.deepStrictEqual(
      result.messages.map((m) => [m.role, m.text]),
      [
        ['user', 'user says'],
        ['assistant', 'assistant says'],
        ['assistant', ''],
      ]
    );
    assert.deepStrictEqual(result.messages[2].toolCalls, [{ name: 'exec', target: 'ls -la' }]);
    assert.strictEqual(result.skipped, 3);
    assert.strictEqual(result.unparseable, 1);
  });

  test('list filters by cwd', async () => {
    const root = await mkdtemp(join(tmpdir(), 's2m-codex-list-'));
    const orig = process.env.CODEX_HOME;
    process.env.CODEX_HOME = root;
    try {
      await codexFixture(root, 'C:\\Users\\saksh\\proj');
      const sessions = codexAdapter.list('C:\\Users\\saksh\\proj');
      assert.ok(sessions.length > 0);
      const other = codexAdapter.list('C:\\Other');
      assert.strictEqual(other.length, 0);
    } finally {
      if (orig !== undefined) process.env.CODEX_HOME = orig;
      else delete process.env.CODEX_HOME;
    }
  });
});

test('codex list with missing sessions root returns empty', async () => {
  const orig = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(tmpdir(), 'does-not-exist-codex');
  try {
    const sessions = codexAdapter.list('C:\\Users\\saksh\\proj');
    assert.deepStrictEqual(sessions, []);
  } finally {
    if (orig !== undefined) process.env.CODEX_HOME = orig;
    else delete process.env.CODEX_HOME;
  }
});

test('codex list excludes unknown projects when metadata is unreadable', async () => {
  const root = await mkdtemp(join(tmpdir(), 's2m-codex-badmeta-'));
  const dir = join(root, 'sessions', '2026', '08', '17');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'rollout-1.jsonl'), 'not json at all\n');
  const orig = process.env.CODEX_HOME;
  process.env.CODEX_HOME = root;
  try {
    const sessions = codexAdapter.list('C:\\Users\\saksh\\proj');
    assert.strictEqual(sessions.length, 0);
  } finally {
    if (orig !== undefined) process.env.CODEX_HOME = orig;
    else delete process.env.CODEX_HOME;
  }
});

test('claude tool_use without target yields undefined target', async () => {
  const dir = await mkdtemp(join(tmpdir(), 's2m-claude-tool-'));
  const projectDir = join(dir, '.claude', 'projects', 'C--Temp--proj');
  await mkdir(projectDir, { recursive: true });
  const file = join(projectDir, 'sess-1.jsonl');
  await writeFile(
    file,
    JSON.stringify({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 't1', name: 'X', input: {} }],
      },
    }) + '\n'
  );
  const ref: SessionRef = { tool: 'claude', path: file, mtimeMs: 0, size: 0 };
  const result = await claudeAdapter.read(ref);
  assert.deepStrictEqual(result.messages[0].toolCalls, [{ name: 'X', target: undefined }]);
});

test('Cursor adapter reads verified local agent-transcript JSONL fixtures', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 's2m-cursor-project-'));
  const projectDir = join(
    homedir(),
    '.cursor',
    'projects',
    cwd.replace(/[^a-zA-Z0-9-]/g, '-'),
    'agent-transcripts',
    'fixture-session'
  );
  await mkdir(projectDir, { recursive: true });
  const path = join(projectDir, 'fixture-session.jsonl');
  await writeFile(
    path,
    await readFile(new URL('./fixtures/cursor/session.jsonl', import.meta.url))
  );
  const [session] = cursorAdapter.list(cwd);
  assert.ok(session !== undefined);
  assert.equal(session.tool, 'cursor');
  assert.equal(session.path, path);
  const result = await cursorAdapter.read(session);
  assert.deepEqual(
    result.messages.map(({ role, text }) => ({ role, text })),
    [
      { role: 'user', text: 'Inspect the verified cursor transcript fixture.' },
      { role: 'assistant', text: 'I will inspect the fixture.' },
      { role: 'user', text: 'Check the follow-up turn.' },
    ]
  );
  assert.equal(result.skipped, 2);
  assert.equal(result.unparseable, 0);
});

describe('planned adapters', () => {
  test('gemini and opencode remain unsupported without verified sessions', async () => {
    for (const adapter of [geminiAdapter, opencodeAdapter]) {
      assert.equal(adapter.supported, false);
      try {
        await adapter.read({ tool: adapter.name, path: 'x', mtimeMs: 0, size: 0 });
        assert.fail('should have thrown');
      } catch (err) {
        assert.ok(err instanceof UnsupportedFormatError);
        assert.strictEqual(err.exitCode, 4);
      }
      assert.deepEqual(adapter.list('.'), []);
    }
  });
});
