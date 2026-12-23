import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, lstat, symlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { installCommands, installHooks } from '../dist/install.js';
import { SKILL_CONTENT } from '../dist/skill-content.js';
import { runHook } from '../dist/hook.js';
import {
  hookLogPath,
  lastHookLogLines,
  logHookError,
  MAX_HOOK_LOG_BYTES,
} from '../dist/hook-log.js';
import { run } from '../dist/cli.js';
import { claudeHome, codexHome, sessionLocations } from '../dist/locations.js';
import { isolateTests } from './helpers.ts';
import { appendGitignore } from '../dist/gitignore.js';

isolateTests();
const settings = (): string => join(claudeHome(), 'settings.json');
const config = (): string => join(codexHome(), 'config.toml');
async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

test('embedded install skill is byte-identical to the repository skill', async () => {
  assert.equal(
    SKILL_CONTENT,
    (await readFile(new URL('../skills/session2md/SKILL.md', import.meta.url), 'utf8')).replace(
      /\r\n/g,
      '\n'
    )
  );
});

test('slash commands use documented formats, respect homes, and install idempotently', async () => {
  const result = await installCommands();
  assert.equal(result.paths.length, 3);
  const claude = await readFile(result.paths[0], 'utf8');
  const codex = await readFile(result.paths[1], 'utf8');
  const skill = await readFile(result.paths[2], 'utf8');
  assert.match(claude, /^---\ndescription:/);
  assert.match(claude, /disable-model-invocation: true/);
  assert.match(claude, /session2md --from claude/);
  assert.match(codex, /session2md --from codex/);
  assert.match(skill, /^---\nname: session2md\ndescription: .+\n---/);
  assert.match(skill, /session2md list/);
  assert.match(skill, /session2md search/);
  assert.match(skill, /--from claude.*--from codex.*--from cursor/);
  assert.equal(
    skill,
    (await readFile(new URL('../skills/session2md/SKILL.md', import.meta.url), 'utf8')).replace(
      /\r\n/g,
      '\n'
    )
  );
  assert.match(result.warnings[0], /deprecated/);
  assert.deepEqual((await installCommands()).changed, []);
  await writeFile(result.paths[0], 'my personal command');
  await assert.rejects(installCommands(), /Refusing to replace/);
  await installCommands({ from: 'claude', force: true });
  assert.equal(await readFile(`${result.paths[0]}.session2md.bak`, 'utf8'), 'my personal command');
  await writeFile(result.paths[2], 'my personal skill');
  await assert.rejects(installCommands({ from: 'claude' }), /Refusing to replace your skill/);
  await installCommands({ from: 'claude', force: true });
  assert.equal(await readFile(`${result.paths[2]}.session2md.bak`, 'utf8'), 'my personal skill');
  await assert.rejects(installCommands({ from: 'cursor' }), /supports/);
});

test('all installer dry runs leave nonexistent directories untouched', async () => {
  assert.equal((await installCommands({ dryRun: true })).changed.length, 3);
  assert.equal((await installHooks({ dryRun: true })).changed.length, 2);
  await assert.rejects(lstat(claudeHome()), { code: 'ENOENT' });
  await assert.rejects(lstat(codexHome()), { code: 'ENOENT' });
});

test('Claude hooks preserve unrelated handlers and settings, back up once and stay idempotent', async () => {
  const before = JSON.stringify({
    permissions: { allow: ['Read'] },
    hooks: {
      Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'echo keep' }] }],
      SessionStart: [{ hooks: [{ type: 'command', command: 'echo start' }] }],
    },
  });
  await put(settings(), before);
  await installHooks({ from: 'claude' });
  const after = await readFile(settings(), 'utf8');
  const parsed = JSON.parse(after) as {
    permissions: unknown;
    hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>;
  };
  assert.deepEqual(parsed.permissions, { allow: ['Read'] });
  assert.equal(parsed.hooks.Stop[0].hooks[0].command, 'echo keep');
  assert.equal(parsed.hooks.Stop.length, 2);
  assert.equal(parsed.hooks.SessionEnd.length, 1);
  assert.equal(parsed.hooks.SessionStart.length, 1);
  assert.deepEqual((await installHooks({ from: 'claude' })).changed, []);
  assert.equal(await readFile(`${settings()}.session2md.bak`, 'utf8'), before);
});

test('Codex root notify preserves literal arrays, comments, tables, and earlier notifier', async () => {
  const before =
    '# config\r\nmodel = "my-model"\r\nnotify = [\r\n  \'node\', # keep callback\r\n  "old.js",\r\n]\r\n[profile.dev]\r\nnotify = ["nested"]\r\n';
  await put(config(), before);
  await installHooks({ from: 'codex' });
  const after = await readFile(config(), 'utf8');
  assert.match(after, /model = "my-model"\r\n/);
  assert.match(after, /\[profile.dev\]\r\nnotify = \["nested"\]/);
  assert.match(after, /--previous/);
  assert.match(after, /old.js/);
  assert.deepEqual((await installHooks({ from: 'codex' })).changed, []);
  assert.equal(await readFile(`${config()}.session2md.bak`, 'utf8'), before);
});

test('Codex inserts at root and does not confuse multiline text with notify or tables', async () => {
  const before = 'text = """\n[not.a.table]\nnotify = ["fake"]\n"""\n[profile]\nx = true\n';
  await put(config(), before);
  await installHooks({ from: 'codex' });
  const after = await readFile(config(), 'utf8');
  assert.ok(after.startsWith('# session2md notify\nnotify = '));
  assert.ok(after.endsWith(before));
  assert.deepEqual((await installHooks({ from: 'codex' })).changed, []);
});

test('malformed settings fail preflight without editing either host configuration', async () => {
  for (const text of [
    '{bad',
    '[]',
    '{"hooks":[]}',
    '{"hooks":{"Stop":{}}}',
    '{"hooks":{"Stop":[{}]}}',
  ]) {
    await put(settings(), text);
    await assert.rejects(installHooks());
    assert.equal(await readFile(settings(), 'utf8'), text);
    await assert.rejects(lstat(config()), { code: 'ENOENT' });
  }
  await writeFile(settings(), '{}');
  for (const text of [
    'notify = "wrong"\n',
    'notify = ["one"]\nnotify = ["two"]\n',
    'notify.foo = 1\n',
    'notify = ["unfinished"\n',
    'notify = ["bad\\q"]\n',
    'notify = ["one" "two"]\n',
    'notify = ]\n',
  ]) {
    await put(config(), text);
    await assert.rejects(installHooks());
    assert.equal(await readFile(settings(), 'utf8'), '{}');
    assert.equal(await readFile(config(), 'utf8'), text);
  }
});

test('installers reject directories and symlink targets', async (t) => {
  await mkdir(settings(), { recursive: true });
  await assert.rejects(installHooks({ from: 'claude' }), /non-regular/);
  const target = join(codexHome(), 'actual.toml');
  await put(target, 'model="x"');
  try {
    await symlink(target, config());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') {
      t.diagnostic('File symlinks unavailable');
      return;
    }
    throw error;
  }
  await assert.rejects(installHooks({ from: 'codex' }), /non-regular/);
});

test('install rejects a symlinked skill directory', async (t) => {
  const target = join(codexHome(), 'linked-skills');
  await mkdir(target, { recursive: true });
  await mkdir(claudeHome(), { recursive: true });
  try {
    await symlink(target, join(claudeHome(), 'skills'), 'dir');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') {
      t.diagnostic('Directory symlinks unavailable');
      return;
    }
    throw error;
  }
  await assert.rejects(installCommands({ from: 'claude' }), /unsafe installation directory/);
  await assert.rejects(lstat(join(target, 'session2md', 'SKILL.md')), { code: 'ENOENT' });
});

async function fixture(): Promise<string> {
  const cwd = join(claudeHome(), 'test-project');
  await mkdir(cwd, { recursive: true });
  await put(
    join(claudeHome(), 'projects', cwd.replace(/[^a-zA-Z0-9-]/g, '-'), 'session.jsonl'),
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'hook conversation' } }) + '\n'
  );
  return cwd;
}

test('installed Claude hook consumes stdin cwd and exports silently with exit zero', async () => {
  const cwd = await fixture();
  await installHooks({ from: 'claude' });
  const installed = JSON.parse(await readFile(settings(), 'utf8')) as {
    hooks: { Stop: Array<{ hooks: Array<{ command: string; args: string[] }> }> };
  };
  const handler = installed.hooks.Stop[0].hooks[0];
  assert.equal(handler.command, process.execPath);
  const child = spawnSync(handler.command, handler.args, {
    input: JSON.stringify({ cwd, hook_event_name: 'Stop' }),
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(child.status, 0);
  assert.equal(child.stdout, '');
  assert.equal(child.stderr, '');
  assert.match(await readFile(join(cwd, '.session2md', 'last.md'), 'utf8'), /hook conversation/);
  assert.equal(await runHook(['claude'], JSON.stringify({ cwd })), 0);
});

test('Codex hook uses notification cwd and retains the previous notifier', async () => {
  const cwd = await fixture();
  const path = join(codexHome(), 'sessions', '2026', '01', '01', 'rollout-test.jsonl');
  await put(
    path,
    [
      { type: 'session_meta', payload: { cwd, id: 'synthetic' } },
      {
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Codex hook' }],
        },
      },
    ]
      .map((obj) => JSON.stringify(obj))
      .join('\n') + '\n'
  );
  const notified = join(cwd, 'notified.txt');
  const previous = [
    process.execPath,
    '-e',
    `require('fs').writeFileSync(${JSON.stringify(notified)}, process.argv.at(-1))`,
  ];
  const raw = JSON.stringify({ type: 'agent-turn-complete', cwd });
  assert.equal(await runHook(['codex', '--previous', JSON.stringify(previous), raw]), 0);
  assert.equal(await readFile(notified, 'utf8'), raw);
  assert.match(await readFile(join(cwd, '.session2md', 'last.md'), 'utf8'), /Codex hook/);
  assert.equal(await runHook(['codex', JSON.stringify({ type: 'other' })]), 0);
});

test('hook errors always exit zero, redact log data, rotate and appear in doctor', async (t) => {
  assert.equal(await runHook(['invalid']), 0);
  assert.equal(await runHook(['claude'], 'bad'), 0);
  assert.equal(await runHook(['claude'], 'null'), 0);
  assert.equal(await runHook(['claude'], '{}'), 0);
  assert.equal(
    await runHook([
      'codex',
      '--previous',
      'false',
      JSON.stringify({ type: 'agent-turn-complete', cwd: process.cwd() }),
    ]),
    0
  );
  const secret = 'sk-proj-' + 'x'.repeat(30);
  await logHookError(new Error(`API_KEY=${secret}\nextra`));
  assert.equal((await readFile(hookLogPath(), 'utf8')).includes(secret), false);
  await writeFile(hookLogPath(), 'x'.repeat(MAX_HOOK_LOG_BYTES));
  await logHookError('rotated');
  assert.equal((await lstat(`${hookLogPath()}.1`)).size, MAX_HOOK_LOG_BYTES);
  assert.ok((await lstat(hookLogPath())).size < MAX_HOOK_LOG_BYTES);
  const logs: string[] = [];
  t.mock.method(console, 'log', (value: unknown) => logs.push(String(value)));
  assert.equal(await run(['node', 'cli', 'doctor', '--json']), 0);
  const report = JSON.parse(logs[0]) as {
    tools: Array<{ path: string; readable: boolean }>;
    hookLog: { lines: string[] };
  };
  assert.ok(
    report.tools.every(
      (tool) => typeof tool.path === 'string' && typeof tool.readable === 'boolean'
    )
  );
  assert.match(report.hookLog.lines.join('\n'), /rotated/);
  assert.equal(Object.keys(sessionLocations()).length, 5);
});

test('CLI installers support JSON, quiet and usage errors without changing real homes', async (t) => {
  const logs: string[] = [];
  t.mock.method(console, 'log', (value: unknown) => logs.push(String(value)));
  t.mock.method(console, 'error', () => {});
  assert.equal(await run(['node', 'cli', 'install', '--json']), 0);
  assert.equal((JSON.parse(logs[0]) as { paths: string[] }).paths.length, 3);
  assert.equal(await run(['node', 'cli', 'install-hooks', '--quiet']), 0);
  assert.equal(await run(['node', 'cli', 'install', 'extra']), 2);
  assert.equal(await run(['node', 'cli', '--from', 'gemini']), 4);
  assert.equal(await run(['node', 'cli', '--hook', '--unknown']), 0);
  assert.ok((await lastHookLogLines()).length > 0);
});

test('gitignore appends literal export paths once, preserves content, and rejects escapes', async () => {
  const cwd = await fixture();
  const file = join(cwd, '.gitignore');
  await writeFile(file, 'node_modules/\r\n');
  const target = join(cwd, 'private [chat].md');
  await appendGitignore(cwd, [target]);
  const content = await readFile(file, 'utf8');
  assert.equal(content, 'node_modules/\r\n/private\\ \\[chat\\].md\r\n');
  await appendGitignore(cwd, [target]);
  assert.equal(await readFile(file, 'utf8'), content);
  await assert.rejects(appendGitignore(cwd, [dirname(cwd)]), /outside/);
});

test('gitignore accepts parent aliases and rejects symlink escapes', async () => {
  const cwd = await fixture();
  const alias = join(dirname(cwd), 'project-alias');
  const outside = join(dirname(cwd), 'outside');
  await mkdir(outside);
  await symlink(cwd, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await appendGitignore(cwd, [join(alias, 'notes', 'chat.md')]);
  assert.equal(await readFile(join(cwd, '.gitignore'), 'utf8'), '/notes/chat.md\n');
  await symlink(outside, join(cwd, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(appendGitignore(cwd, [join(cwd, 'escape', 'chat.md')]), /outside/);
  assert.equal(await readFile(join(cwd, '.gitignore'), 'utf8'), '/notes/chat.md\n');
});

test('interactive gitignore offer uses stderr and only writes after yes', async (t) => {
  const cwd = await fixture();
  const git = spawnSync('git', ['init', '--quiet', cwd], { windowsHide: true });
  if (git.status !== 0) {
    t.skip('git unavailable');
    return;
  }
  const module = new URL('../dist/gitignore.js', import.meta.url).href;
  const target = join(cwd, 'chat.md');
  const source = `process.stdin.isTTY = true; process.stderr.isTTY = true; const {offerGitignore} = await import(${JSON.stringify(module)}); await offerGitignore(${JSON.stringify(cwd)}, [${JSON.stringify(target)}]);`;
  for (const input of ['no\n', 'yes\n']) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
      input,
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, '');
    assert.match(child.stderr, /Append 1 export path/);
    if (input === 'no\n') await assert.rejects(lstat(join(cwd, '.gitignore')), { code: 'ENOENT' });
  }
  assert.equal(await readFile(join(cwd, '.gitignore'), 'utf8'), '/chat.md\n');
});
