import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, access, mkdir } from 'node:fs/promises';
import { isolatedTemp as mkdtemp, isolateTests } from './helpers.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyToClipboard, parseArgs, run } from '../dist/cli.js';
import { SessionCache } from '../dist/cache.js';
import { exportSession, listSessions } from '../dist/index.js';
import { SessionNotFoundError } from '../dist/errors.js';
import type { ToolId } from '../dist/types.js';

isolateTests();

describe('parseArgs', () => {
  test('defaults to document command', () => {
    const { command, flags } = parseArgs([]);
    assert.strictEqual(command, 'document');
    assert.deepStrictEqual(flags, {});
  });

  test('parses --from value', () => {
    const { flags } = parseArgs(['--from', 'claude']);
    assert.strictEqual(flags.from, 'claude');
  });

  test('parses --from=value', () => {
    const { flags } = parseArgs(['--from=codex']);
    assert.strictEqual(flags.from, 'codex');
  });

  test('parses --no-* flags as true for negative config keys', () => {
    const { flags } = parseArgs(['--no-redact', '--no-cache']);
    assert.strictEqual(flags.noRedact, true);
    assert.strictEqual(flags.noCache, true);
  });

  test('parses boolean flags as true', () => {
    const { flags } = parseArgs(['--json', '--list', '--dry-run', '--debug']);
    assert.strictEqual(flags.json, true);
    assert.strictEqual(flags.list, true);
    assert.strictEqual(flags.dryRun, true);
    assert.strictEqual(flags.debug, true);
  });

  test('parses --out path', () => {
    const { flags } = parseArgs(['--out', './chat.md']);
    assert.strictEqual(flags.out, './chat.md');
  });

  test('parses since, stdout, copy and format options', () => {
    const { flags } = parseArgs(['--since', '2w', '--stdout', '--copy', '--format', 'json']);
    assert.equal(flags.since, '2w');
    assert.equal(flags.stdout, true);
    assert.equal(flags.copy, true);
    assert.equal(flags.format, 'json');
  });

  test('recognizes commands', () => {
    assert.strictEqual(parseArgs(['doctor']).command, 'doctor');
    assert.strictEqual(parseArgs(['install']).command, 'install');
    assert.strictEqual(parseArgs(['watch']).command, 'watch');
    assert.deepStrictEqual(parseArgs(['cache', 'clear']).args, ['clear']);
    assert.deepStrictEqual(parseArgs(['completion', 'zsh']).args, ['zsh']);
  });
});

function enc(cwd: string): string {
  return cwd.replace(/[/\\:]/g, '-');
}

async function claudeSessionDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 's2m-e2e-'));
  const cwd = root;
  const projects = join(root, '.claude', 'projects', enc(cwd));
  await mkdir(projects, { recursive: true });
  await writeFile(
    join(projects, 'sess.jsonl'),
    [
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: 'hello world' },
        timestamp: '2026-01-01T00:00:00Z',
      }),
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'hi there' }],
        },
        timestamp: '2026-01-01T00:00:01Z',
      }),
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: 'sk-proj-1234567890abcdef is secret' },
      }),
    ].join('\n') + '\n'
  );
  process.env.CLAUDE_CONFIG_DIR = join(root, '.claude');
  return cwd;
}

describe('exportSession e2e', () => {
  test('exports latest claude session to markdown', async () => {
    const cwd = await claudeSessionDir();
    const out = join(cwd, 'CONVERSATION.md');
    const result = await exportSession({
      from: 'claude' as ToolId,
      cwd,
      out,
    });
    assert.strictEqual(result.outPath, out);
    assert.strictEqual(result.tool, 'claude');
    assert.ok(result.messageCount >= 2);
    const content = await readFile(out, 'utf8');
    assert.ok(content.includes('## User\n\nhello world'));
    assert.ok(content.includes('## Assistant\n\nhi there'));
    // redacted by default
    assert.ok(!content.includes('sk-proj-1234567890abcdef'));
    assert.ok(content.includes('sk-[REDACTED]'));
  });

  test('no-redact keeps secrets verbatim', async () => {
    const cwd = await claudeSessionDir();
    const out = join(cwd, 'CONVERSATION.md');
    await exportSession({ from: 'claude' as ToolId, cwd, out, redact: false });
    const content = await readFile(out, 'utf8');
    assert.ok(content.includes('sk-proj-1234567890abcdef'));
  });

  test('listSessions returns sessions', async () => {
    const cwd = await claudeSessionDir();
    const sessions = await listSessions({ from: 'claude' as ToolId, cwd });
    assert.strictEqual(sessions.length, 1);
    assert.strictEqual(sessions[0].tool, 'claude');
  });

  test('listSessions throws SessionNotFoundError when none', async () => {
    const empty = await mkdtemp(join(tmpdir(), 's2m-empty-'));
    try {
      await listSessions({ from: 'claude' as ToolId, cwd: empty });
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(err instanceof SessionNotFoundError);
      assert.strictEqual(err.exitCode, 3);
    }
  });

  test('dry-run does not write', async () => {
    const cwd = await claudeSessionDir();
    const out = join(cwd, 'CONVERSATION.md');
    const result = await exportSession({
      from: 'claude' as ToolId,
      cwd,
      out,
      dryRun: true,
    });
    assert.strictEqual(result.outPath, out);
    await assert.rejects(access(out), { code: 'ENOENT' });
  });
});

describe('CLI run', () => {
  test('--version exits 0', async () => {
    const code = await run(['node', 'cli', '--version']);
    assert.strictEqual(code, 0);
  });

  test('--help exits 0', async () => {
    const code = await run(['node', 'cli', '--help']);
    assert.strictEqual(code, 0);
  });

  test('unknown command exits 2', async () => {
    const code = await run(['node', 'cli', 'frobnicate']);
    assert.strictEqual(code, 2);
  });

  test('watch rejects --all with exit 2 and a clear message', async () => {
    const errors: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => errors.push(args.map(String).join(' '));
    try {
      assert.equal(await run(['node', 'cli', 'watch', '--all']), 2);
      assert.match(errors.join(' '), /watch does not support --all/);
    } finally {
      console.error = originalError;
    }
  });

  test('--list with no sessions exits 3', async () => {
    const empty = await mkdtemp(join(tmpdir(), 's2m-nolist-'));
    process.env.CLAUDE_CONFIG_DIR = join(empty, '.claude');
    const code = await run(['node', 'cli', '--list', '--from', 'claude']);
    assert.strictEqual(code, 3);
  });

  test('installed commands and diagnostics exit 0', async () => {
    assert.strictEqual(await run(['node', 'cli', 'install', '--quiet']), 0);
    assert.strictEqual(await run(['node', 'cli', 'install-hooks', '--quiet']), 0);
    assert.strictEqual(await run(['node', 'cli', 'doctor']), 0);
    assert.strictEqual(await run(['node', 'cli', 'cache', 'clear']), 0);
    assert.strictEqual(await run(['node', 'cli', 'completion', 'bash']), 0);
    assert.strictEqual(await run(['node', 'cli', 'completion', 'zsh']), 0);
    assert.strictEqual(await run(['node', 'cli', 'completion', 'fish']), 0);
  });

  test('doctor reports Claude retention safely for unset, set, missing, invalid and unreadable settings', async () => {
    const root = await mkdtemp(join(tmpdir(), 's2m-retention-'));
    process.env.CLAUDE_CONFIG_DIR = root;
    const settings = join(root, 'settings.json');
    const originalLog = console.log;
    const logs: string[] = [];
    console.log = (...args: unknown[]) => logs.push(String(args[0]));
    const readReport = async (): Promise<Record<string, unknown>> => {
      logs.length = 0;
      assert.equal(await run(['node', 'cli', 'doctor', '--json']), 0);
      return JSON.parse(logs.join('\n')) as Record<string, unknown>;
    };
    try {
      let report = await readReport();
      assert.match((report.retention as { claude: { status: string } }).claude.status, /ENOENT/);
      await writeFile(settings, '{}');
      report = await readReport();
      assert.equal((report.retention as { claude: { status: string } }).claude.status, 'unset');
      assert.match(JSON.stringify(report), /managed and project settings are not inspected/);
      await writeFile(settings, '{"cleanupPeriodDays":3650}');
      report = await readReport();
      assert.equal(
        (report.retention as { claude: { cleanupPeriodDays: number } }).claude.cleanupPeriodDays,
        3650
      );
      await writeFile(settings, '{');
      report = await readReport();
      assert.match(
        (report.retention as { claude: { status: string } }).claude.status,
        /unreadable or invalid JSON/
      );
      await import('node:fs/promises').then(({ unlink }) => unlink(settings));
      report = await readReport();
      assert.match((report.retention as { claude: { status: string } }).claude.status, /ENOENT/);
      await mkdir(settings);
      report = await readReport();
      assert.match(
        (report.retention as { claude: { status: string } }).claude.status,
        /EISDIR|illegal operation/i
      );
    } finally {
      console.log = originalLog;
    }
  });

  test('completion with bad shell exits 2', async () => {
    assert.strictEqual(await run(['node', 'cli', 'completion', 'powershell']), 2);
  });

  test('invalid since, unsupported format, and stdout all without merge exit 2', async () => {
    assert.equal(await run(['node', 'cli', 'list', '--since', 'yesterday']), 2);
    assert.equal(await run(['node', 'cli', '--format', 'yaml']), 2);
    assert.equal(await run(['node', 'cli', '--stdout', '--all']), 2);
    assert.equal(await run(['node', 'cli', '--stdout', '--format', 'json']), 2);
  });

  test('stdout emits redacted Markdown without creating output or cache files', async () => {
    const cwd = await claudeSessionDir();
    const previousCwd = process.cwd();
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => logs.push(String(args[0]));
    try {
      process.chdir(cwd);
      assert.equal(await run(['node', 'cli', '--from', 'claude', '--stdout']), 0);
      assert.match(logs.join('\n'), /^---\ngenerator: session2md/);
      assert.match(logs.join('\n'), /sk-\[REDACTED\]/);
      await assert.rejects(access(join(cwd, 'CONVERSATION.md')), { code: 'ENOENT' });
      await assert.rejects(access(new SessionCache().file), { code: 'ENOENT' });
    } finally {
      console.log = originalLog;
      process.chdir(previousCwd);
    }
  });

  test('stdout with all and merge prints the archive without writing it', async () => {
    const cwd = await claudeSessionDir();
    const previousCwd = process.cwd();
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => logs.push(String(args[0]));
    const out = join(cwd, 'archive.md');
    try {
      process.chdir(cwd);
      assert.equal(
        await run([
          'node',
          'cli',
          '--all',
          '--merge',
          '--stdout',
          '--from',
          'claude',
          '--out',
          out,
        ]),
        0
      );
      assert.match(logs.join('\n'), /^---\ngenerator: session2md/);
      await assert.rejects(access(out), { code: 'ENOENT' });
    } finally {
      console.log = originalLog;
      process.chdir(previousCwd);
    }
  });

  test('JSON export is redacted and recognized for overwrite; handwritten JSON needs force', async () => {
    const cwd = await claudeSessionDir();
    const previousCwd = process.cwd();
    const out = join(cwd, 'conversation.json');
    const errors: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => errors.push(String(args[0]));
    try {
      process.chdir(cwd);
      assert.equal(
        await run(['node', 'cli', '--from', 'claude', '--format', 'json', '--out', out]),
        0
      );
      const data = JSON.parse(await readFile(out, 'utf8')) as {
        tool: string;
        messages: Array<{ text: string }>;
      };
      assert.equal(data.tool, 'claude');
      assert.ok(data.messages.length >= 2);
      assert.ok(!JSON.stringify(data).includes('sk-proj-1234567890abcdef'));
      assert.equal(
        await run(['node', 'cli', '--from', 'claude', '--format', 'json', '--out', out]),
        0
      );
      await writeFile(out, '{handwritten:true}\n');
      assert.equal(
        await run(['node', 'cli', '--from', 'claude', '--format', 'json', '--out', out]),
        2
      );
      assert.equal(
        await run(['node', 'cli', '--from', 'claude', '--format', 'json', '--force', '--out', out]),
        0
      );
      assert.match(errors.join('\n'), /unmarked file/);
    } finally {
      console.error = originalError;
      process.chdir(previousCwd);
    }
  });

  test('copy reports unavailable clipboard command without throwing', () => {
    assert.equal(copyToClipboard('test', [['session2md-missing-clipboard-tool', []]]), false);
  });

  test('copy falls back with a warning while keeping the export when clipboard is unavailable', async () => {
    const cwd = await claudeSessionDir();
    const previousCwd = process.cwd();
    const previousPath = process.env.PATH;
    const errors: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => errors.push(String(args[0]));
    try {
      process.chdir(cwd);
      process.env.PATH = join(cwd, 'empty-path');
      assert.equal(await run(['node', 'cli', '--from', 'claude', '--copy', '--quiet']), 0);
      assert.ok((await readFile(join(cwd, 'CONVERSATION.md'), 'utf8')).startsWith('---\n'));
      assert.match(errors.join('\n'), /no available clipboard command/);
    } finally {
      console.error = originalError;
      process.chdir(previousCwd);
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });

  test('since filters all, indexed list, and indexed search by session start', async () => {
    const cwd = await claudeSessionDir();
    const previousCwd = process.cwd();
    const logs: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...args: unknown[]) => logs.push(String(args[0]));
    console.error = (...args: unknown[]) => logs.push(String(args[0]));
    try {
      process.chdir(cwd);
      assert.equal(
        await run(['node', 'cli', '--all', '--from', 'claude', '--since', '2099-01-01']),
        3
      );
      assert.equal(
        await run(['node', 'cli', '--all', '--from', 'claude', '--since', '2020-01-01', '--quiet']),
        0
      );
      assert.equal(await run(['node', 'cli', 'list', '--since', '2099-01-01']), 0);
      assert.equal(await run(['node', 'cli', 'search', 'hello', '--since', '2099-01-01']), 3);
      assert.equal(await run(['node', 'cli', 'search', 'hello', '--since', '2020-01-01']), 0);
    } finally {
      console.log = originalLog;
      console.error = originalError;
      process.chdir(previousCwd);
    }
  });

  test('JSON all-export writes JSON files but Markdown search ignores them', async () => {
    const cwd = await claudeSessionDir();
    const previousCwd = process.cwd();
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => logs.push(String(args[0]));
    try {
      process.chdir(cwd);
      assert.equal(
        await run(['node', 'cli', '--all', '--format', 'json', '--from', 'claude', '--quiet']),
        0
      );
      assert.ok(logs.length === 0);
      assert.equal(await run(['node', 'cli', 'search', 'hello']), 3);
    } finally {
      console.log = originalLog;
      process.chdir(previousCwd);
    }
  });

  test('export to a missing parent requires --mkdir and exits 2', async () => {
    const root = await mkdtemp(join(tmpdir(), 's2m-unwritable-'));
    const claudeRoot = join(root, '.claude');
    const projects = join(claudeRoot, 'projects', enc(root));
    await mkdir(projects, { recursive: true });
    await writeFile(
      join(projects, 'sess.jsonl'),
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: 'hi' },
      }) + '\n'
    );
    const origClaude = process.env.CLAUDE_CONFIG_DIR;
    const origCodex = process.env.CODEX_HOME;
    const origCwd = process.cwd();
    process.env.CLAUDE_CONFIG_DIR = claudeRoot;
    process.env.CODEX_HOME = join(tmpdir(), 'no-codex');
    process.chdir(root);
    try {
      const code = await run([
        'node',
        'cli',
        '--from',
        'claude',
        '--out',
        join(tmpdir(), 'does-not-exist', 'out.md'),
      ]);
      assert.strictEqual(code, 2);
    } finally {
      process.chdir(origCwd);
      if (origClaude === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = origClaude;
      if (origCodex === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = origCodex;
    }
  });

  test('--json prints JSON result', async () => {
    const origCwd = process.cwd();
    const cwd = await claudeSessionDir();
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => logs.push(String(args[0]));
    try {
      process.chdir(cwd);
      const code = await run(['node', 'cli', '--json', '--from', 'claude']);
      assert.strictEqual(code, 0);
      const parsed = JSON.parse(logs.join('\n'));
      assert.strictEqual(parsed.tool, 'claude');
      assert.ok(parsed.messageCount >= 2);
    } finally {
      console.log = origLog;
      process.chdir(origCwd);
    }
  });
});
