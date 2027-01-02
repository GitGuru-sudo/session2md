import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  appendFile,
  writeFile,
  readFile,
  mkdir,
  lstat,
  readdir,
  symlink,
  utimes,
  cp,
  unlink,
} from 'node:fs/promises';
import { join, dirname, sep } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, run } from '../dist/cli.js';
import { loadConfig } from '../dist/config.js';
import {
  exportSession,
  exportSessions,
  listSessions,
  listIndexedSessions,
  searchSessions,
  adapterSchemaVersions,
} from '../dist/index.js';
import { claudeAdapter } from '../dist/adapters/claude.js';
import { codexAdapter } from '../dist/adapters/codex.js';
import { render } from '../dist/core/render.js';
import { normalizeMessages } from '../dist/core/normalize.js';
import { redactPatterns } from '../dist/core/redact.js';
import {
  MAX_LINE_BYTES,
  MARKER,
  streamLines,
  validateOutput,
  writeFileAtomic,
  mapFsError,
  cleanupTempFiles,
} from '../dist/io.js';
import { SessionCache, tailHash } from '../dist/cache.js';
import { withFileLock } from '../dist/lock.js';
import { lastHookLogLines } from '../dist/hook-log.js';
import {
  PermissionError,
  SessionNotFoundError,
  UsageError,
  CorruptSessionError,
} from '../dist/errors.js';
import { isolatedTemp, isolateTests } from './helpers.ts';
import type { Message, SessionRef } from '../dist/types.js';

isolateTests();
const user = (text: string): string =>
  JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n';
const assistant = (text: string): string =>
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: text } }) + '\n';
async function fixture(
  content = user('hello') + assistant('world')
): Promise<{ cwd: string; path: string; out: string }> {
  const cwd = await isolatedTemp(join(tmpdir(), 's2m.my project-'));
  const root = join(cwd, '.claude');
  const dir = join(root, 'projects', cwd.replace(/[^a-zA-Z0-9-]/g, '-'));
  await mkdir(dir, { recursive: true });
  const path = join(dir, 'session.jsonl');
  await writeFile(path, content);
  process.env.CLAUDE_CONFIG_DIR = root;
  return { cwd, path, out: join(cwd, 'CONVERSATION.md') };
}
function ref(path: string, tool: 'claude' | 'codex' = 'claude'): SessionRef {
  return { path, tool, mtimeMs: 0, size: 0 };
}
async function capture(
  action: () => Promise<number>
): Promise<{ code: number; stdout: string; stderr: string }> {
  const originalLog = console.log;
  const originalError = console.error;
  const out: string[] = [];
  const err: string[] = [];
  console.log = (...args: unknown[]) => {
    out.push(args.map(String).join(' '));
  };
  console.error = (...args: unknown[]) => {
    err.push(args.map(String).join(' '));
  };
  try {
    return { code: await action(), stdout: out.join('\n'), stderr: err.join('\n') };
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}
async function cli(cwd: string, ...args: string[]): Promise<Awaited<ReturnType<typeof capture>>> {
  const previous = process.cwd();
  process.chdir(cwd);
  try {
    return await capture(() => run(['node', 'cli', ...args]));
  } finally {
    process.chdir(previous);
  }
}

test('boolean flags preserve commands and negative flags enable the negative config key', () => {
  assert.equal(parseArgs(['--json', 'doctor']).command, 'doctor');
  assert.equal(parseArgs(['--dry-run', 'cache', 'clear']).command, 'cache');
  assert.deepEqual(parseArgs(['--no-redact', '--no-cache']).flags, {
    noRedact: true,
    noCache: true,
  });
  assert.equal(parseArgs(['--quiet=false']).flags.quiet, false);
  assert.deepEqual(parseArgs(['--', 'document']).args, []);
});

for (const flag of [
  '--no-',
  '--unknown',
  '--from',
  '--out',
  '--from=',
  '--out=',
  '--json=doctor',
  '-x',
]) {
  test(`invalid argument ${flag} is a usage error`, async () => {
    assert.throws(() => parseArgs([flag]), UsageError);
    const result = await capture(() => run(['node', 'cli', flag]));
    assert.equal(result.code, 2);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
  });
}

test('config preserves absent output, reads multiword env flags and DEBUG, validates tool', () => {
  assert.equal(loadConfig({}, tmpdir()).out, undefined);
  process.env.SESSION2MD_DRY_RUN = 'yes';
  process.env.SESSION2MD_NOCACHE = '1';
  process.env.SESSION2MD_NO_REDACT = 'on';
  process.env.DEBUG = 'other,session2md';
  const cfg = loadConfig({}, tmpdir());
  assert.equal(cfg.dryRun, true);
  assert.equal(cfg.noCache, true);
  assert.equal(cfg.noRedact, true);
  assert.equal(cfg.debug, true);
  assert.throws(() => loadConfig({ from: 'bogus' }, tmpdir()), UsageError);
  assert.equal(loadConfig({ out: './hello.md' }, tmpdir()).explicitOut, true);
});

test('render keeps prose, distinct tool calls and verbatim whitespace; omits empty turns', () => {
  const text = 'Explanation\n\n```js\nconst a = 1;\n\n\nconst b = 2;\n```\n  ';
  const messages: Message[] = [
    { role: 'assistant', text, toolCalls: [{ name: 'Read', target: 'a.ts\nnext' }] },
    { role: 'user', text: '' },
  ];
  const output = render(messages);
  assert.ok(output.startsWith(MARKER + '\n\n'));
  assert.ok(output.includes(text));
  assert.ok(output.includes('[tool: Read - a.ts next]'));
  assert.equal(output.includes('## User'), false);
  assert.equal(
    normalizeMessages([
      { role: 'assistant', text: '', toolCalls: [{ name: 'a' }] },
      { role: 'assistant', text: '', toolCalls: [{ name: 'b' }] },
    ]).length,
    2
  );
});

test('Claude ignores tool results, metadata, compaction and thinking without empty turns', async () => {
  const data =
    [
      {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', content: 'sensitive tool output' }],
        },
      },
      {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'private' }] },
      },
      { type: 'user', isMeta: true, message: { role: 'user', content: 'internal' } },
      { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'summary' } },
    ]
      .map((obj) => JSON.stringify(obj))
      .join('\n') + '\n';
  const f = await fixture(data + user('real'));
  const result = await claudeAdapter.read(ref(f.path));
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].text, 'real');
  assert.equal(result.skipped, 4);
  assert.equal(result.unparseable, 0);
});

test('Claude finds paths with dots/spaces and excludes nested subagent sessions', async () => {
  const f = await fixture();
  const nested = join(dirname(f.path), 'session', 'subagents');
  await mkdir(nested, { recursive: true });
  await writeFile(join(nested, 'newest.jsonl'), user('subagent'));
  const sessions = claudeAdapter.list(f.cwd);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].path, f.path);
});

test('Codex handles real function/custom calls, legacy calls, output and developer events', async () => {
  const f = await fixture();
  const lines = [
    {
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: 'git status' }),
      },
    },
    {
      type: 'response_item',
      payload: { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch' },
    },
    { type: 'custom_tool_call', name: 'Read', input: JSON.stringify({ path: 'src/index.ts' }) },
    { type: 'response_item', payload: { type: 'function_call_output', output: 'private output' } },
    { type: 'response_item', payload: { type: 'message', role: 'developer', content: 'internal' } },
    {
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'done' }],
      },
    },
  ];
  await writeFile(f.path, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  const result = await codexAdapter.read(ref(f.path, 'codex'));
  assert.equal(result.messages.length, 4);
  assert.equal(result.skipped, 2);
  assert.equal(result.unparseable, 0);
  assert.equal(result.messages[0].toolCalls?.[0].target, 'git status');
  assert.equal(result.messages[1].toolCalls?.[0].target, '*** Begin Patch');
  assert.equal(result.messages[2].toolCalls?.[0].target, 'src/index.ts');
});

test('Codex metadata larger than 64 KB is matched exactly; missing cwd never leaks projects', async () => {
  const f = await fixture();
  const root = join(f.cwd, 'codex');
  const dir = join(root, 'sessions', '2026', '12', '18');
  await mkdir(dir, { recursive: true });
  process.env.CODEX_HOME = root;
  const file = join(dir, 'rollout.jsonl');
  await writeFile(
    file,
    JSON.stringify({
      type: 'session_meta',
      payload: { id: 'test-session', base_instructions: 'x'.repeat(100000), cwd: f.cwd },
    }) + '\n'
  );
  await writeFile(
    join(dir, 'unknown.jsonl'),
    JSON.stringify({ type: 'session_meta', payload: {} }) + '\n'
  );
  assert.equal(codexAdapter.list(f.cwd + sep).length, 1);
  assert.equal(codexAdapter.list(f.cwd)[0].title, 'test-session');
  assert.equal(codexAdapter.list(join(f.cwd, 'other')).length, 0);
  assert.equal(codexAdapter.list('').length, 2);
});

test('auto detection lists both tools once and exports the newest project session', async (t) => {
  const f = await fixture();
  const second = { ...ref(f.path), tool: 'codex' as const, mtimeMs: 999 };
  const first = { ...ref(f.path), mtimeMs: 1 };
  const claude = t.mock.method(claudeAdapter, 'list', () => [first]);
  const codex = t.mock.method(codexAdapter, 'list', () => [second]);
  t.mock.method(claudeAdapter, 'detect', () => true);
  t.mock.method(codexAdapter, 'detect', () => true);
  assert.equal((await listSessions({ cwd: f.cwd })).length, 2);
  assert.equal(claude.mock.callCount(), 1);
  assert.equal(codex.mock.callCount(), 1);
  t.mock.method(codexAdapter, 'read', () => claudeAdapter.read(first));
  const result = await exportSession({ cwd: f.cwd, noCache: true });
  assert.equal(result.tool, 'codex');
  assert.equal(claude.mock.callCount(), 2);
  assert.equal(codex.mock.callCount(), 2);
  assert.deepEqual(Object.values(adapterSchemaVersions()), [3, 3, 3, 3, 4]);
});

test('single exports begin with YAML frontmatter and include session metadata', async () => {
  const startedAt = '2025-02-03T04:05:06.000Z';
  const f = await fixture(
    JSON.stringify({
      type: 'user',
      timestamp: startedAt,
      message: { role: 'user', content: 'hello' },
    }) + '\n'
  );
  await exportSession({ cwd: f.cwd });
  const markdown = await readFile(f.out, 'utf8');
  assert.ok(markdown.startsWith('---\ngenerator: session2md\n'));
  assert.ok(markdown.includes(`---\n${MARKER}\n\n`));
  assert.match(markdown, /tool: "claude"/);
  assert.match(markdown, new RegExp(`date: "${startedAt}"`));
  assert.ok(markdown.includes(`cwd: ${JSON.stringify(f.cwd)}`));
  assert.match(markdown, /messages: 1\s*\n/);
  assert.match(markdown, /redacted: true/);
  assert.doesNotMatch(markdown, /branch:/);
  assert.ok(markdown.endsWith('## User\n\nhello\n'));
});

test('default export uses CONVERSATION.md and separately counts redactions and malformed lines', async () => {
  const token = 'sk-proj-1234567890abcdef';
  const f = await fixture(
    user(token) +
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Inspecting' },
            {
              type: 'tool_use',
              name: 'Bash',
              input: { command: `curl -H "Authorization: Bearer ${token}"` },
            },
          ],
        },
      }) +
      '\nnot json\n' +
      JSON.stringify({ type: 'system' }) +
      '\n'
  );
  const result = await exportSession({ from: 'claude', cwd: f.cwd, noCache: true });
  assert.equal(result.outPath, f.out);
  assert.equal(result.messageCount, 2);
  assert.equal(result.skippedLines, 1);
  assert.equal(result.unparseableLines, 1);
  assert.equal(result.redactedCount, 2);
  const output = await readFile(f.out, 'utf8');
  assert.ok(output.includes('Inspecting'));
  assert.ok(!output.includes(token));
  const response = await cli(f.cwd, '--from', 'claude', '--no-redact', '--no-cache', '--json');
  assert.equal(response.code, 0);
  assert.match(response.stderr, /skipped 1 unparseable lines/);
  assert.equal((JSON.parse(response.stdout) as { redactedCount: number }).redactedCount, 0);
  assert.ok((await readFile(f.out, 'utf8')).includes(token));
  assert.equal((await cli(f.cwd, '--from', 'claude', '--quiet')).stderr, '');
});

test('CLI reports usage errors without stack traces and shows stacks only with explicit debug', async () => {
  const f = await fixture();
  for (const args of [
    ['--from', 'bogus'],
    ['--merge'],
    ['--all', '--list'],
    ['document', 'extra'],
    ['doctor', 'extra'],
    ['cache'],
    ['completion', 'powershell'],
    ['no-command'],
  ]) {
    const result = await cli(f.cwd, ...args);
    assert.equal(result.code, 2);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
  }
  const debug = await cli(f.cwd, '--debug', '--from', 'bogus');
  assert.match(debug.stderr, /\n\s+at /);
  process.env.DEBUG = 'session2md';
  assert.match((await cli(f.cwd, '--from', 'bogus')).stderr, /\n\s+at /);
});

test('CLI maps read permissions to exit 5, missing sources to 3, corrupt sessions to 4', async (t) => {
  const f = await fixture('broken\n');
  assert.equal((await cli(f.cwd, '--from', 'claude')).code, 4);
  t.mock.method(claudeAdapter, 'read', async () => {
    throw Object.assign(new Error('denied'), { code: 'EACCES' });
  });
  assert.equal((await cli(f.cwd, '--from', 'claude')).code, 5);
  t.mock.restoreAll();
  t.mock.method(claudeAdapter, 'read', async () => {
    throw Object.assign(new Error('gone'), { code: 'ENOENT' });
  });
  assert.equal((await cli(f.cwd, '--from', 'claude')).code, 3);
  assert.throws(() => mapFsError({ code: 'EPERM' }, 'test'), PermissionError);
  assert.throws(() => mapFsError({ code: 'ENOENT' }, 'test'), SessionNotFoundError);
  await assert.rejects(exportSession({ from: 'bogus' as 'claude', cwd: f.cwd }), UsageError);
});

test('existing documents are protected, generated files re-export, and --force is explicit', async () => {
  const f = await fixture();
  await writeFile(f.out, '# Handwritten\nKeep me');
  await assert.rejects(exportSession({ cwd: f.cwd }), /unmarked file/);
  assert.equal(await readFile(f.out, 'utf8'), '# Handwritten\nKeep me');
  assert.equal((await cli(f.cwd, '--force', '--from', 'claude')).code, 0);
  assert.ok((await readFile(f.out, 'utf8')).startsWith('---\ngenerator: session2md\n'));
  await exportSession({ cwd: f.cwd });
  await writeFile(f.out, `${MARKER}\n---\ntool: claude\n---\n\n## User\n\nold layout\n`);
  assert.equal((await exportSession({ cwd: f.cwd })).cached, false);
  assert.ok((await readFile(f.out, 'utf8')).startsWith('---\ngenerator: session2md\n'));
  await writeFile(f.out, `---\ntool: claude\n---\n${MARKER}\n\n## User\n\nnew layout\n`);
  assert.equal((await exportSession({ cwd: f.cwd })).cached, false);
  assert.ok((await readFile(f.out, 'utf8')).startsWith('---\ngenerator: session2md\n'));
  assert.equal((await exportSession({ cwd: f.cwd })).cached, true);
  assert.equal(
    (await readdir(f.cwd)).filter((name) => name.endsWith('.tmp') || name.endsWith('.lock')).length,
    0
  );
});

test('programmatic/config output stays in cwd; explicit CLI output may use ..', async () => {
  const f = await fixture();
  const outside = await isolatedTemp(join(tmpdir(), 's2m-outside-'));
  const output = join(outside, 'chat.md');
  await assert.rejects(exportSession({ cwd: f.cwd, out: output }), /inside the working directory/);
  await writeFile(join(f.cwd, '.session2mdrc.json'), JSON.stringify({ out: output }));
  assert.equal((await cli(f.cwd, '--from', 'claude')).code, 2);
  assert.equal((await cli(f.cwd, '--from', 'claude', '--out', output)).code, 0);
  await assert.rejects(
    validateOutput(output, { cwd: f.cwd, explicitOut: true, hook: true }),
    UsageError
  );
  await assert.rejects(validateOutput('bad\0name', { cwd: f.cwd }), UsageError);
  await assert.rejects(validateOutput('', { cwd: f.cwd }), UsageError);
  await assert.rejects(validateOutput(f.cwd, { cwd: f.cwd, explicitOut: true }), /regular file/);
  const homeOutput = join(homedir(), 'session2md-test-path.md');
  assert.equal(
    await validateOutput('~/session2md-test-path.md', {
      cwd: f.cwd,
      explicitOut: true,
      dryRun: true,
      force: true,
    }),
    homeOutput
  );
});

test('missing output parents require mkdir, and dry-run creates nothing', async () => {
  const f = await fixture();
  const out = join(f.cwd, 'nested', 'deeper', 'chat.md');
  await assert.rejects(exportSession({ cwd: f.cwd, out }), /Use --mkdir/);
  const dry = await exportSession({ cwd: f.cwd, out, mkdir: true, dryRun: true });
  assert.equal(dry.outPath, out);
  await assert.rejects(lstat(dirname(out)), { code: 'ENOENT' });
  await exportSession({ cwd: f.cwd, out, mkdir: true });
  assert.ok((await readFile(out, 'utf8')).includes('hello'));
  if (process.platform !== 'win32') assert.equal((await lstat(out)).mode & 0o777, 0o600);
});

test('symlinked output and parent escapes are rejected; session walkers skip directory links', async (t) => {
  const f = await fixture();
  const outside = await isolatedTemp(join(tmpdir(), 's2m-link-outside-'));
  await writeFile(join(outside, 'hidden.jsonl'), user('outside'));
  const link = join(dirname(f.path), 'linked');
  await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(claudeAdapter.list(f.cwd).length, 1);
  const escape = join(f.cwd, 'escape');
  await symlink(outside, escape, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(
    validateOutput(join(escape, 'chat.md'), { cwd: f.cwd }),
    /inside the working directory/
  );
  await assert.rejects(validateOutput(escape, { cwd: f.cwd, directory: true }), /symlink output/);
  try {
    await symlink(join(outside, 'hidden.jsonl'), f.out, 'file');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') {
      t.diagnostic(
        'File symlinks require Windows developer mode; directory junction coverage passed.'
      );
      return;
    }
    throw error;
  }
  await assert.rejects(exportSession({ cwd: f.cwd, force: true }), /symlink output/);
});

test('all sessions produce stable filenames and a linked manifest; merge creates a single archive', async () => {
  const f = await fixture();
  await writeFile(join(dirname(f.path), 'session-two.jsonl'), user('another session'));
  const result = await exportSessions({ cwd: f.cwd });
  assert.equal(result.exports.length, 2);
  const manifest = await readFile(join(result.outPath, 'index.md'), 'utf8');
  assert.ok(manifest.startsWith('---\ngenerator: session2md\n'));
  for (const item of result.exports)
    assert.ok(manifest.includes(item.outPath.split(sep).at(-1) ?? 'missing'));
  assert.deepEqual(
    (await exportSessions({ cwd: f.cwd })).exports.map((item) => item.outPath),
    result.exports.map((item) => item.outPath)
  );
  await assert.rejects(exportSessions({ cwd: f.cwd, out: 'archive.md' }), /requires --merge/);
  await assert.rejects(exportSessions({ cwd: f.cwd, merge: true }), /requires --out/);
  await assert.rejects(exportSessions({ cwd: f.cwd, out: 'new-dir' }), /Use --mkdir/);
  const merged = await exportSessions({ cwd: f.cwd, out: 'archive.md', merge: true });
  const text = await readFile(merged.outPath, 'utf8');
  assert.ok(text.startsWith('---\ngenerator: session2md\n'));
  assert.ok(text.includes('another session'));
  assert.ok(text.includes('hello'));
  assert.equal((text.match(/<!-- session2md -->/g) ?? []).length, 1);
  assert.match(text, /tool: "archive"/);
  assert.match(text, /messages: 3\s*\n/);
  const response = await cli(f.cwd, '--all', '--json');
  assert.equal(response.code, 0);
  assert.equal((JSON.parse(response.stdout) as { exports: unknown[] }).exports.length, 2);
});

test('indexed exports skip unchanged sources and list/search indexed Markdown', async () => {
  const f = await fixture(user('  Find   this phrase  ') + assistant('response text'));
  const initial = await exportSessions({ cwd: f.cwd });
  assert.equal(initial.exports[0].cached, false);
  const indexed = await listIndexedSessions({ cwd: f.cwd });
  assert.equal(indexed.length, 1);
  assert.equal(indexed[0].title, 'Find this phrase');
  assert.equal(indexed[0].messageCount, 2);
  assert.ok(indexed[0].startedAt.length > 0);
  assert.equal((await exportSessions({ cwd: f.cwd })).exports[0].cached, true);
  const matches = await searchSessions('RESPONSE TEXT', { cwd: f.cwd });
  assert.equal(matches.length, 1);
  assert.match(matches[0].snippet, /response text/i);
  assert.ok(matches[0].line > 0);
  const searchCli = await cli(f.cwd, 'search', 'response text', '--json');
  assert.equal(searchCli.code, 0);
  assert.equal(JSON.parse(searchCli.stdout).length, 1);
  const noMatch = await cli(f.cwd, 'search', 'not present');
  assert.equal(noMatch.code, 3);
  const listCli = await cli(f.cwd, 'list', '--json');
  assert.equal(listCli.code, 0);
  assert.equal(JSON.parse(listCli.stdout).length, 1);
});

test('search supports regex, bounded context and since filters with usage errors', async () => {
  const f = await fixture(
    user('before context') + assistant('target line') + user('after context')
  );
  await exportSessions({ cwd: f.cwd });
  const regex = await searchSessions('target\\s+line', { cwd: f.cwd, regex: true, context: 10 });
  assert.equal(regex.length, 1);
  assert.ok((regex[0]?.before?.length ?? 0) > 0);
  assert.ok((regex[0]?.after?.length ?? 0) > 0);
  assert.deepEqual(
    await searchSessions('target\\s+line', { cwd: f.cwd, regex: true, since: '2099-01-01' }),
    []
  );
  assert.equal(
    (await cli(f.cwd, 'search', 'target\\s+line', '--regex', '--context', '10', '--json')).code,
    0
  );
  assert.equal((await cli(f.cwd, 'search', '[', '--regex')).code, 2);
  assert.equal((await cli(f.cwd, 'search', 'target', '--context', '11')).code, 2);
  assert.equal((await cli(f.cwd, 'search', 'target', '--context', '1.5')).code, 2);
});

test('index skips missing exports during search and recreates them during --all', async () => {
  const f = await fixture();
  const initial = await exportSessions({ cwd: f.cwd });
  await unlink(initial.exports[0].outPath);
  assert.deepEqual(await searchSessions('hello', { cwd: f.cwd }), []);
  const rebuilt = await exportSessions({ cwd: f.cwd });
  assert.equal(rebuilt.exports[0].cached, false);
  assert.match(await readFile(rebuilt.exports[0].outPath, 'utf8'), /hello/);
});

test('corrupt session index rebuilds with a warning', async () => {
  const f = await fixture();
  await exportSessions({ cwd: f.cwd });
  await writeFile(join(f.cwd, '.session2md', 'index.json'), '{bad json');
  const rebuilt = await exportSessions({ cwd: f.cwd });
  assert.match(rebuilt.warnings.join(' '), /Corrupt session index.*rebuilding/i);
  assert.equal((await listIndexedSessions({ cwd: f.cwd })).length, 1);
});

test('all dry-run is read-only; preflight prevents partial overwrite of existing documents', async () => {
  const f = await fixture();
  const result = await exportSessions({ cwd: f.cwd, dryRun: true });
  assert.equal(result.exports.length, 1);
  await assert.rejects(lstat(result.outPath), { code: 'ENOENT' });
  const output = await exportSessions({ cwd: f.cwd });
  await writeFile(output.exports[0].outPath, 'keep my notes');
  const manifest = await readFile(join(output.outPath, 'index.md'), 'utf8');
  await assert.rejects(exportSessions({ cwd: f.cwd }), /unmarked file/);
  assert.equal(await readFile(join(output.outPath, 'index.md'), 'utf8'), manifest);
});

test('complete byte records handle CRLF, multibyte chunks and an unfinished final line', async () => {
  const first = user('🙂'.repeat(20000)).replace(/\n$/, '\r\n');
  const partial = user('waiting').slice(0, -1);
  const f = await fixture(first + partial);
  const result = await claudeAdapter.read(ref(f.path));
  assert.equal(result.messages.length, 1);
  assert.equal(result.offset, Buffer.byteLength(first));
  assert.equal(result.messages[0].text, '🙂'.repeat(20000));
  await appendFile(f.path, '\n');
  const tail = await claudeAdapter.read(ref(f.path), result.offset);
  assert.equal(tail.messages[0].text, 'waiting');
  const lines: string[] = [];
  for await (const line of streamLines(f.path)) lines.push(line);
  assert.equal(lines.length, 2);
});

test('oversized corrupt lines are counted once without swallowing later messages', async () => {
  const f = await fixture('x'.repeat(MAX_LINE_BYTES + 4096) + '\n' + user('recovered'));
  const result = await claudeAdapter.read(ref(f.path));
  assert.equal(result.unparseable, 1);
  assert.equal(result.messages[0].text, 'recovered');
  await assert.rejects(claudeAdapter.read(ref(join(f.cwd, 'missing.jsonl'))), SessionNotFoundError);
});

test('incremental export seeks to a complete byte offset, matches a full export, and preserves deduplication', async (t) => {
  const f = await fixture();
  const initial = await exportSession({ cwd: f.cwd });
  assert.equal(initial.cached, false);
  const spy = t.mock.method(claudeAdapter, 'read');
  const unchanged = await exportSession({ cwd: f.cwd });
  assert.equal(unchanged.cached, true);
  assert.equal(unchanged.messageCount, 2);
  assert.equal(
    spy.mock.calls[0].arguments[1],
    Buffer.byteLength(user('hello') + assistant('world'))
  );
  const incomplete = user('new 🙂').slice(0, -3);
  await appendFile(f.path, assistant('world') + incomplete);
  const partial = await exportSession({ cwd: f.cwd });
  assert.equal(partial.cached, true);
  assert.equal(partial.messageCount, 2);
  await appendFile(f.path, user('new 🙂').slice(-3));
  const appended = await exportSession({ cwd: f.cwd });
  assert.equal(appended.cached, true);
  assert.equal(appended.messageCount, 3);
  const incremental = await readFile(f.out, 'utf8');
  const full = await exportSession({ cwd: f.cwd, noCache: true, out: 'full.md' });
  assert.equal(await readFile(full.outPath, 'utf8'), incremental);
  const cacheText = await readFile(new SessionCache().file, 'utf8');
  assert.equal(cacheText.includes('new 🙂'), false);
});

test('incremental exports recover after truncation, changed output, changed redaction and edited session tail', async () => {
  const f = await fixture(user('sk-proj-1234567890abcdef'));
  await exportSession({ cwd: f.cwd });
  await writeFile(f.out, MARKER + '\n\n# User edited this export\n');
  assert.equal((await exportSession({ cwd: f.cwd })).cached, false);
  assert.equal((await exportSession({ cwd: f.cwd, redact: false })).cached, false);
  await writeFile(f.path, user('new'));
  const truncated = await exportSession({ cwd: f.cwd, redact: false });
  assert.equal(truncated.cached, false);
  assert.equal(truncated.messageCount, 1);
  await writeFile(f.path, user('wow'));
  assert.equal((await exportSession({ cwd: f.cwd, redact: false })).cached, false);
  assert.match(await readFile(f.out, 'utf8'), /wow/);
});

test('cache validates data, serializes concurrent upserts, misses stale metadata, and clears', async () => {
  const directory = await isolatedTemp(join(tmpdir(), 's2m-cache-'));
  const cache = new SessionCache(directory);
  assert.equal(await cache.get('x', 1, 2), null);
  const entry = { path: 'x', mtimeMs: 1, size: 2, messageCount: 3 };
  await cache.set(entry);
  assert.deepEqual(await cache.get('x', 1, 2), entry);
  assert.equal(await cache.get('x', 2, 2), null);
  assert.equal(await cache.get('x', 1, 3), null);
  await Promise.all(Array.from({ length: 10 }, (_, i) => cache.set({ ...entry, path: `p${i}` })));
  for (let i = 0; i < 10; i++) assert.ok(await cache.find(`p${i}`));
  await assert.rejects(cache.set({ ...entry, size: NaN }), TypeError);
  await writeFile(
    cache.file,
    JSON.stringify([{ path: 'x', mtimeMs: 1, size: 'bad', messageCount: 3 }])
  );
  assert.equal(await cache.get('x', 1, 2), null);
  await writeFile(cache.file, 'not json');
  assert.equal(await cache.find('x'), null);
  await cache.clear();
  assert.equal(await cache.find('x'), null);
  const f = await fixture();
  const response = await cli(f.cwd, 'cache', 'clear', '--json');
  assert.equal(response.code, 0);
  assert.equal((JSON.parse(response.stdout) as { cleared: boolean }).cleared, true);
});

test('old adapter cache schema triggers a full export rebuild', async () => {
  const f = await fixture();
  await exportSession({ cwd: f.cwd });
  const cache = new SessionCache();
  const entries = JSON.parse(await readFile(cache.file, 'utf8')) as Array<{
    schemaVersion: number;
  }>;
  entries[0].schemaVersion = 2;
  await writeFile(cache.file, JSON.stringify(entries));
  const rebuilt = await exportSession({ cwd: f.cwd });
  assert.equal(rebuilt.cached, false);
  assert.equal((await cache.find(f.path, f.out))?.schemaVersion, 3);
});

test('concurrent cache writers preserve every entry across repeated lock creation and removal', async () => {
  const directory = await isolatedTemp(join(tmpdir(), 's2m-cache-contention-'));
  for (let round = 0; round < 3; round++) {
    await Promise.all(
      Array.from({ length: 15 }, (_, i) =>
        new SessionCache(directory).set({
          path: `round-${round}-writer-${i}`,
          mtimeMs: 1,
          size: 2,
          messageCount: 3,
        })
      )
    );
  }
  const entries = JSON.parse(await readFile(join(directory, 'index.json'), 'utf8')) as unknown[];
  assert.equal(entries.length, 45);
  for (let round = 0; round < 3; round++)
    for (let i = 0; i < 15; i++)
      assert.ok(await new SessionCache(directory).find(`round-${round}-writer-${i}`));
  assert.deepEqual(await readdir(directory), ['index.json']);
});

test('no-cache skips both cache reads and writes; dry-run never updates the cache', async (t) => {
  const f = await fixture();
  const find = t.mock.method(SessionCache.prototype, 'find');
  const set = t.mock.method(SessionCache.prototype, 'set');
  await exportSession({ cwd: f.cwd, noCache: true });
  assert.equal(find.mock.callCount(), 0);
  assert.equal(set.mock.callCount(), 0);
  await exportSession({ cwd: f.cwd, dryRun: true });
  assert.equal(set.mock.callCount(), 0);
});

test('cache failures do not lose a successful export', async (t) => {
  const f = await fixture();
  t.mock.method(SessionCache.prototype, 'set', async () => {
    throw new Error('unavailable');
  });
  const result = await exportSession({ cwd: f.cwd });
  assert.match(result.warnings.join(' '), /cache could not be updated/);
  assert.match(await readFile(result.outPath, 'utf8'), /hello/);
});

test('locks reject live owners, recover dead owners, and always release after errors', async () => {
  const f = await fixture();
  const lock = join(f.cwd, 'export.lock');
  await withFileLock(lock, async () => {
    await assert.rejects(
      withFileLock(lock, async () => 1),
      /Another export/
    );
  });
  await assert.rejects(lstat(lock), { code: 'ENOENT' });
  const dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true });
  assert.equal(dead.status, 0);
  await writeFile(lock, JSON.stringify({ pid: dead.pid, timestamp: 0 }));
  assert.equal(await withFileLock(lock, async () => 42), 42);
  await assert.rejects(
    withFileLock(lock, async () => {
      throw new Error('failure');
    }),
    /failure/
  );
  await assert.rejects(lstat(lock), { code: 'ENOENT' });
});

test('old live locks stay owned, old malformed locks recover, and shutdown cleans owned locks', async () => {
  const f = await fixture();
  const lock = join(f.cwd, 'export.lock');
  const old = new Date(Date.now() - 10 * 60 * 1000);
  await writeFile(lock, JSON.stringify({ pid: process.pid, timestamp: 0 }));
  await utimes(lock, old, old);
  await assert.rejects(
    withFileLock(lock, async () => 1),
    /Another export/
  );
  await writeFile(lock, '');
  await utimes(lock, old, old);
  assert.equal(await withFileLock(lock, async () => 42), 42);
  await withFileLock(lock, async () => {
    cleanupTempFiles();
    await assert.rejects(lstat(lock), { code: 'ENOENT' });
  });
});

test('bad optional cache fields fall back to a complete session read', async () => {
  const f = await fixture();
  await exportSession({ cwd: f.cwd });
  const file = new SessionCache().file;
  assert.ok(file.startsWith(dirname(process.env.LOCALAPPDATA ?? '') + sep));
  const entries = JSON.parse(await readFile(file, 'utf8')) as Array<Record<string, unknown>>;
  const entry = entries.find((item) => item.path === f.path && item.outPath === f.out);
  assert.ok(entry);
  entry.offset = 'invalid';
  await writeFile(file, JSON.stringify(entries));
  const result = await exportSession({ cwd: f.cwd });
  assert.equal(result.cached, false);
  assert.equal(result.messageCount, 2);
});

test('atomic write failures remove temp files; source/output collisions are blocked', async () => {
  const f = await fixture();
  await assert.rejects(writeFileAtomic(f.cwd, 'not a file'));
  assert.equal(
    (await readdir(dirname(f.cwd))).filter((name) => name.startsWith('.session2md-')).length,
    0
  );
  await assert.rejects(exportSession({ cwd: f.cwd, out: f.path, force: true }), /source session/);
  cleanupTempFiles();
  assert.equal(await tailHash(f.path, 1000000), '');
});

for (const merged of [false, true]) {
  test(`${merged ? 'merged' : 'single'} exports reject source collisions through directory aliases`, async () => {
    const f = await fixture();
    const alias = join(f.cwd, 'source-alias');
    await symlink(dirname(f.path), alias, process.platform === 'win32' ? 'junction' : 'dir');
    const original = await readFile(f.path, 'utf8');
    const options = {
      cwd: f.cwd,
      from: 'claude' as const,
      out: join(alias, 'session.jsonl'),
      force: true,
    };
    await assert.rejects(
      merged ? exportSessions({ ...options, merge: true }) : exportSession(options),
      /source session/
    );
    assert.equal(await readFile(f.path, 'utf8'), original);
    assert.equal((await claudeAdapter.read(ref(f.path))).messages.length, 2);
  });
}

test('CLI hook failures stay silent and log diagnostics while ordinary errors remain visible', async () => {
  const f = await fixture();
  const ordinary = await cli(f.cwd, '--quiet', '--from', 'codex');
  assert.equal(ordinary.code, 3);
  assert.match(ordinary.stderr, /No codex sessions/);
  for (const args of [
    ['--hook', '--quiet', '--from', 'codex'],
    ['--hook', '--quiet', '--unknown'],
    ['--hook', '--quiet', '--from', 'invalid'],
  ]) {
    const result = await cli(f.cwd, ...args);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  }
  process.env.SESSION2MD_HOOK = 'true';
  const configured = await cli(f.cwd, '--quiet', '--from', 'codex');
  assert.equal(configured.code, 0);
  assert.equal(configured.stdout, '');
  assert.equal(configured.stderr, '');
  const log = (await lastHookLogLines()).join('\n');
  assert.match(log, /No codex sessions/);
  assert.match(log, /Unknown flag: --unknown/);
  assert.match(log, /Unknown tool: invalid/);
});

for (const value of ['1', 'true', 'yes', 'on', 'TRUE']) {
  test(`environment hook ${value} suppresses and logs errors before config resolves`, async () => {
    const f = await fixture();
    process.env.SESSION2MD_HOOK = value;
    for (const args of [
      ['--quiet', '--unknown'],
      ['--quiet', '--from', 'invalid'],
      ['--quiet', '--from'],
    ]) {
      assert.deepEqual(await cli(f.cwd, ...args), { code: 0, stdout: '', stderr: '' });
    }
    const log = (await lastHookLogLines()).join('\n');
    assert.match(log, /Unknown flag: --unknown/);
    assert.match(log, /Unknown tool: invalid/);
    assert.match(log, /--from requires a value/);
  });
}

test('early hook detection respects explicit false, repeated flags, and argument boundaries', async () => {
  const f = await fixture();
  process.env.SESSION2MD_HOOK = 'true';
  for (const args of [
    ['--hook=false', '--unknown'],
    ['--unknown', '--hook=false'],
    ['--hook', '--hook=false', '--from', 'invalid'],
    ['--hook=false', '--from', 'codex'],
  ]) {
    const result = await cli(f.cwd, ...args);
    assert.ok(result.code > 0);
    assert.notEqual(result.stderr, '');
  }
  assert.deepEqual(await cli(f.cwd, '--hook=false', '--hook', '--unknown'), {
    code: 0,
    stdout: '',
    stderr: '',
  });
  delete process.env.SESSION2MD_HOOK;
  for (const args of [
    ['--unknown', '--', '--hook'],
    ['--out', '--hook'],
  ]) {
    assert.equal((await cli(f.cwd, ...args)).code, 2);
  }
  for (const value of ['false', '0', 'off', 'invalid']) {
    process.env.SESSION2MD_HOOK = value;
    assert.equal((await cli(f.cwd, '--unknown')).code, 2);
  }
});

test('hook exports use the internal directory, suppress fatal errors, and reject escaped paths', async () => {
  const f = await fixture();
  const result = await cli(f.cwd, '--hook', '--from', 'claude', '--json');
  assert.equal(result.code, 0);
  assert.ok(
    (await readFile(join(f.cwd, '.session2md', 'last.md'), 'utf8')).startsWith(
      '---\ngenerator: session2md\n'
    )
  );
  const outside = await isolatedTemp(join(tmpdir(), 's2m-hook-outside-'));
  const rejected = await cli(f.cwd, '--hook', '--out', join(outside, 'chat.md'));
  assert.equal(rejected.code, 0);
  assert.equal(rejected.stderr, '');
  assert.match((await lastHookLogLines()).join('\n'), /inside the working directory/);
});

test('doctor JSON and all completions include supported commands and safety flags', async () => {
  const f = await fixture();
  const report = await cli(f.cwd, '--json', 'doctor');
  assert.equal(report.code, 0);
  const tools = (JSON.parse(report.stdout) as { tools: { name: string; supported: boolean }[] })
    .tools;
  assert.equal(tools.length, 5);
  assert.deepEqual(
    tools
      .filter((tool) => tool.supported)
      .map((tool) => tool.name)
      .sort(),
    ['claude', 'codex', 'cursor']
  );
  const help = await cli(f.cwd, '--help');
  assert.match(help.stdout, /auto, claude, codex, cursor/);
  assert.doesNotMatch(help.stdout, /gemini|opencode/i);
  assert.equal((await cli(f.cwd, 'doctor', '--quiet')).stdout, '');
  for (const shell of ['bash', 'zsh', 'fish']) {
    const result = await cli(f.cwd, 'completion', shell);
    assert.equal(result.code, 0);
    assert.match(result.stdout, /session2md/);
    assert.match(result.stdout, /merge/);
    assert.match(result.stdout, /force/);
    assert.match(result.stdout, /mkdir/);
    assert.match(result.stdout, /auto claude codex cursor/);
    assert.doesNotMatch(result.stdout, /gemini|opencode/i);
  }
});

test('CLI version follows installed package metadata after a release version bump', async () => {
  const f = await fixture();
  const installed = join(f.cwd, 'installed-package');
  await mkdir(installed);
  await cp(new URL('../dist/', import.meta.url), join(installed, 'dist'), { recursive: true });
  await writeFile(
    join(installed, 'package.json'),
    JSON.stringify({ name: 'session2md', type: 'module', version: '9.8.7' })
  );
  const result = spawnSync(process.execPath, [join(installed, 'dist', 'cli.js'), '--version'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '9.8.7');
});

test('Claude plugin version matches the package version', async () => {
  const packageJson = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8')
  ) as { version: string };
  const pluginJson = JSON.parse(
    await readFile(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8')
  ) as { version: string };
  assert.equal(pluginJson.version, packageJson.version);
});

test('entrypoint works through an npm-style symlink and importing another cli.js has no side effects', async (t) => {
  const f = await fixture();
  const { version } = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8')
  ) as { version: string };
  const entry = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const importer = join(f.cwd, 'cli.js');
  await writeFile(
    importer,
    `import(${JSON.stringify(pathToFileURL(entry).href)}).then(() => console.log('imported'));`
  );
  const imported = spawnSync(process.execPath, [importer], { encoding: 'utf8', windowsHide: true });
  assert.equal(imported.status, 0);
  assert.equal(imported.stdout.trim(), 'imported');
  const link = join(f.cwd, 'session2md');
  try {
    await symlink(entry, link, 'file');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') {
      t.diagnostic('Windows file symlink unavailable; direct entrypoint smoke check used.');
      const direct = spawnSync(process.execPath, [entry, '--version'], {
        encoding: 'utf8',
        windowsHide: true,
      });
      assert.equal(direct.stdout.trim(), version);
      return;
    }
    throw error;
  }
  const result = spawnSync(process.execPath, [link, '--version'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), version);
});

test('git repositories warn for exports without an ignore rule', async (t) => {
  const f = await fixture();
  const init = spawnSync('git', ['init', '--quiet', f.cwd], { windowsHide: true });
  if (init.status !== 0) {
    t.skip('git unavailable');
    return;
  }
  assert.ok(
    (await exportSession({ cwd: f.cwd })).warnings.some((warning) =>
      warning.includes('not gitignored')
    )
  );
  await writeFile(join(f.cwd, '.gitignore'), 'CONVERSATION.md\n');
  assert.deepEqual((await exportSession({ cwd: f.cwd })).warnings, []);
});

test('redaction covers common provider tokens and CRLF env values without erasing prose', () => {
  const values = [
    'sk-ant-' + 'a'.repeat(20),
    'gho_' + 'a'.repeat(20),
    'github_pat_' + 'a'.repeat(30),
    'AIza' + 'a'.repeat(35),
    'ASIA' + 'A'.repeat(16),
    'xoxb-' + 'a'.repeat(20),
    'sk_live_' + 'a'.repeat(20),
  ];
  for (const value of values) assert.equal(redactPatterns(value).text.includes(value), false);
  const prose =
    'the token: is used for authentication\npassword: must be rotated\nPassword: see below';
  assert.deepEqual(redactPatterns(prose), { text: prose, count: 0 });
  const env = redactPatterns('API_KEY="secret value"\r\nDB_PASSWORD=hunter2\r\n');
  assert.equal(env.text.includes('secret value'), false);
  assert.equal(env.text.includes('hunter2'), false);
});

test('corrupt conversation events count as malformed while normal non-message events are ignored', async () => {
  const f = await fixture(
    'null\n[]\n123\n{"type":"user"}\n{"type":"assistant","message":{"role":"assistant"}}\n' +
      user('ok')
  );
  const result = await claudeAdapter.read(ref(f.path));
  assert.equal(result.unparseable, 5);
  assert.equal(result.messages[0].text, 'ok');
  await writeFile(f.path, 'bad\n');
  await assert.rejects(exportSession({ cwd: f.cwd }), CorruptSessionError);
  await writeFile(f.path, '');
  assert.equal((await claudeAdapter.read(ref(f.path))).offset, 0);
  await writeFile(f.path, user('different'));
  const now = new Date();
  await utimes(f.path, now, now);
  assert.equal((await exportSession({ cwd: f.cwd })).messageCount, 1);
});
