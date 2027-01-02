import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, open, appendFile, lstat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { claudeAdapter } from '../dist/adapters/claude.js';
import { codexAdapter } from '../dist/adapters/codex.js';
import { exportSession, exportSessions } from '../dist/index.js';
import { normalizeMessages } from '../dist/core/normalize.js';
import { render } from '../dist/core/render.js';
import type { Message, SessionRef } from '../dist/types.js';
import { isolateTests } from './helpers.ts';

isolateTests();
async function fixture(): Promise<{ cwd: string; path: string; ref: SessionRef }> {
  const home = process.env.CLAUDE_CONFIG_DIR ?? '';
  const cwd = join(home, 'project');
  await mkdir(cwd, { recursive: true });
  const dir = join(home, 'projects', cwd.replace(/[^a-zA-Z0-9-]/g, '-'));
  await mkdir(dir, { recursive: true });
  const path = join(dir, 'synthetic.jsonl');
  await writeFile(path, '');
  return { cwd, path, ref: { path, tool: 'claude', mtimeMs: 0, size: 0 } };
}

function exportedBody(markdown: string): string {
  const start = markdown.indexOf('\n<!-- session2md -->\n\n');
  assert.ok(markdown.startsWith('---\ngenerator: session2md\n'));
  assert.notEqual(start, -1);
  return markdown.slice(start + '\n<!-- session2md -->\n\n'.length);
}

test('Markdown snapshot preserves prose, code whitespace, paths, and concise tool calls', async () => {
  const messages: Message[] = [
    {
      role: 'user',
      text: 'Inspect src/main.ts.\n\n```ts\nconst answer = 42;\n\n\nconsole.log(answer);\n```',
    },
    {
      role: 'assistant',
      text: "I'll inspect the file.",
      toolCalls: [{ name: 'Read', target: 'src/main.ts' }],
    },
  ];
  assert.equal(
    render(messages),
    (await readFile(new URL('./fixtures/conversation.md', import.meta.url), 'utf8')).replace(
      /\r\n/g,
      '\n'
    )
  );
});

test('streaming batches stay bounded, deduplicate across boundaries, and match a complete render', async () => {
  const f = await fixture();
  const messages: Message[] = Array.from({ length: 150 }, (_, i) => ({
    role: 'user',
    text: `message ${i}`,
  }));
  messages.splice(64, 0, messages[63]);
  await writeFile(
    f.path,
    messages
      .map((message) =>
        JSON.stringify({ type: 'user', message: { role: 'user', content: message.text } })
      )
      .join('\n') + '\n'
  );
  let total = 0;
  const result = await claudeAdapter.read(f.ref, 0, async (batch) => {
    assert.ok(batch.length <= 64);
    total += batch.length;
  });
  assert.equal(total, 151);
  assert.deepEqual(result.messages, []);
  const expected = render(normalizeMessages(messages));
  const exported = await exportSession({ cwd: f.cwd });
  assert.equal(exported.messageCount, 150);
  assert.equal(
    exportedBody(await readFile(exported.outPath, 'utf8')),
    expected.slice('<!-- session2md -->\n\n'.length)
  );
  await appendFile(
    f.path,
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'last' } }) + '\n'
  );
  const extended = await exportSession({ cwd: f.cwd });
  assert.equal(extended.cached, true);
  assert.equal(
    exportedBody(await readFile(extended.outPath, 'utf8')),
    render([...normalizeMessages(messages), { role: 'user', text: 'last' }]).slice(
      '<!-- session2md -->\n\n'.length
    )
  );
  const archive = await exportSessions({ cwd: f.cwd, merge: true, out: 'archive.md' });
  assert.equal(archive.exports[0].messageCount, 151);
});

test('TOC is opt-in, redacts and links collapsed user titles, and rebuilds when toggled', async () => {
  const f = await fixture();
  await writeFile(
    f.path,
    [
      {
        type: 'user',
        message: { role: 'user', content: '  Find   token sk-abcdefghijklmnopqrstuvwxyz123456  ' },
      },
      { type: 'assistant', message: { role: 'assistant', content: 'Done.' } },
      { type: 'user', message: { role: 'user', content: 'Second question' } },
    ]
      .map((entry) => JSON.stringify(entry))
      .join('\n') + '\n'
  );
  const plain = await exportSession({ cwd: f.cwd });
  const plainText = await readFile(plain.outPath, 'utf8');
  assert.doesNotMatch(plainText, /## Contents/);
  const withToc = await exportSession({ cwd: f.cwd, toc: true });
  assert.equal(withToc.cached, false);
  const tocText = await readFile(withToc.outPath, 'utf8');
  assert.match(tocText, /## Contents/);
  assert.match(tocText, /Find token/);
  assert.match(tocText, /REDACTED/);
  assert.match(tocText, /#user-1/);
  assert.match(tocText, /#user-2/);
  assert.match(tocText, /<a id=user-1><\/a>/);
  assert.match(tocText, /<a id=user-2><\/a>/);
  const toggledOff = await exportSession({ cwd: f.cwd });
  assert.equal(toggledOff.cached, false);
  assert.doesNotMatch(await readFile(toggledOff.outPath, 'utf8'), /## Contents/);
});

test('merged archive TOC links user messages across session sections', async () => {
  const f = await fixture();
  await writeFile(
    f.path,
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'First' } }) + '\n'
  );
  const secondPath = join(f.path, '..', 'second.jsonl');
  await writeFile(
    secondPath,
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'Second' } }) + '\n'
  );
  const result = await exportSessions({
    cwd: f.cwd,
    from: 'claude',
    merge: true,
    out: 'archive.md',
    toc: true,
  });
  const archive = await readFile(result.outPath, 'utf8');
  assert.match(archive, /- \[Second\]\(#user-1\)\n- \[First\]\(#user-2\)/);
  assert.match(archive, /<a id=user-1><\/a>/);
  assert.match(archive, /<a id=user-2><\/a>/);
});
test('watch incrementally updates and custom-redacts the newest session, switches sessions and cleans up', async () => {
  const f = await fixture();
  await writeFile(
    join(f.cwd, '.session2mdrc.json'),
    JSON.stringify({
      redact: { rules: [{ name: 'internal-id', pattern: 'ACME-[0-9]{6}', flags: 'g' }] },
    })
  );
  await writeFile(
    f.path,
    JSON.stringify({
      type: 'user',
      message: { role: 'user', content: 'Initial watch ACME-123456' },
    }) + '\n'
  );
  const cliPath = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const child = spawn(
    process.execPath,
    [cliPath, 'watch', '--from', 'claude', '--out', 'watch.md'],
    {
      cwd: f.cwd,
      env: process.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  const childClosed = new Promise<void>((resolveClose) =>
    child.once('close', () => resolveClose())
  );
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const waitFor = async (predicate: () => boolean | Promise<boolean>): Promise<void> => {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await predicate()) return;
      if (child.exitCode !== null) throw new Error(`watch exited early: ${stderr}`);
      await sleep(50);
    }
    throw new Error(`Timed out waiting for watch output. stdout=${stdout} stderr=${stderr}`);
  };
  try {
    await waitFor(() => stdout.includes('Updated'));
    const outputPath = join(f.cwd, 'watch.md');
    assert.match(await readFile(outputPath, 'utf8'), /\[REDACTED:internal-id\]/);
    const unchangedStat = await lstat(outputPath);
    await sleep(900);
    assert.equal((await lstat(outputPath)).mtimeMs, unchangedStat.mtimeMs);
    await appendFile(
      f.path,
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'Appended update' } }) + '\n'
    );
    await waitFor(() => stdout.split('Updated').length >= 3);
    assert.match(await readFile(outputPath, 'utf8'), /Appended update/);
    const newerPath = join(f.path, '..', 'newer-session.jsonl');
    await writeFile(
      newerPath,
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'Newer session' } }) + '\n'
    );
    const future = new Date(Date.now() + 5000);
    await utimes(newerPath, future, future);
    await waitFor(() => stdout.includes('Switched to newer session: newer-session.jsonl'));
    assert.equal(stdout.trim().split(/\r?\n/).length, 3);
    await waitFor(async () => (await readFile(outputPath, 'utf8')).includes('Newer session'));
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await childClosed;
  }
  if (process.platform !== 'win32')
    await assert.rejects(lstat(join(f.cwd, 'watch.md.session2md.lock')), { code: 'ENOENT' });
  const leftovers = (await import('node:fs/promises')).readdir(f.cwd);
  assert.ok(!(await leftovers).some((name) => name.endsWith('.tmp')));
});
test('CLI exports a conversation larger than its 48 MB heap without buffering the transcript', async () => {
  const f = await fixture();
  const handle = await open(f.path, 'w');
  try {
    const text = 'Synthetic conversation text. '.repeat(2048);
    for (let i = 0; i < 1100; i++)
      await handle.writeFile(
        JSON.stringify({ type: 'user', message: { role: 'user', content: `${i}: ${text}` } }) + '\n'
      );
  } finally {
    await handle.close();
  }
  assert.ok((await lstat(f.path)).size > 48 * 1024 * 1024);
  const child = spawnSync(
    process.execPath,
    [
      '--max-old-space-size=48',
      fileURLToPath(new URL('../dist/cli.js', import.meta.url)),
      '--from',
      'claude',
      '--quiet',
      '--no-cache',
    ],
    {
      cwd: f.cwd,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60000,
    }
  );
  assert.equal(child.status, 0, child.stderr);
  assert.ok((await lstat(join(f.cwd, 'CONVERSATION.md'))).size > 48 * 1024 * 1024);
});

test('Codex omits injected environment messages', async () => {
  const f = await fixture();
  await writeFile(
    f.path,
    JSON.stringify({
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: '<environment_context>\ncwd: /tmp\n</environment_context>',
      },
    }) + '\n'
  );
  assert.deepEqual((await codexAdapter.read({ ...f.ref, tool: 'codex' })).messages, []);
});
