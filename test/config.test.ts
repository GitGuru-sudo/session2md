import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { isolatedTemp as mkdtemp, isolateTests } from './helpers.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../dist/config.js';

isolateTests();

describe('loadConfig', () => {
  test('defaults when nothing is set', () => {
    const cfg = loadConfig({}, tmpdir());
    assert.strictEqual(cfg.from, 'auto');
    assert.strictEqual(cfg.noRedact, false);
    assert.strictEqual(cfg.json, false);
    assert.strictEqual(cfg.dryRun, false);
    assert.strictEqual(cfg.toc, false);
    assert.strictEqual(cfg.out, undefined);
  });

  test('env vars override defaults', () => {
    const orig = process.env.SESSION2MD_FROM;
    const orig2 = process.env.SESSION2MD_DEBUG;
    const orig3 = process.env.SESSION2MD_TOC;
    process.env.SESSION2MD_FROM = 'codex';
    process.env.SESSION2MD_DEBUG = '1';
    process.env.SESSION2MD_TOC = 'true';
    try {
      const cfg = loadConfig({}, tmpdir());
      assert.strictEqual(cfg.from, 'codex');
      assert.strictEqual(cfg.debug, true);
      assert.strictEqual(cfg.toc, true);
    } finally {
      if (orig === undefined) delete process.env.SESSION2MD_FROM;
      else process.env.SESSION2MD_FROM = orig;
      if (orig2 === undefined) delete process.env.SESSION2MD_DEBUG;
      else process.env.SESSION2MD_DEBUG = orig2;
      if (orig3 === undefined) delete process.env.SESSION2MD_TOC;
      else process.env.SESSION2MD_TOC = orig3;
    }
  });

  test('.session2mdrc.json in cwd overrides defaults (no env set)', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 's2m-rc-'));
    await writeFile(
      join(cwd, '.session2mdrc.json'),
      JSON.stringify({ from: 'gemini', dryRun: true, out: './custom.md' })
    );
    const orig = process.env.SESSION2MD_FROM;
    delete process.env.SESSION2MD_FROM;
    try {
      const cfg = loadConfig({}, cwd);
      assert.strictEqual(cfg.from, 'gemini');
      assert.strictEqual(cfg.dryRun, true);
      assert.strictEqual(cfg.out, './custom.md');
    } finally {
      if (orig === undefined) delete process.env.SESSION2MD_FROM;
      else process.env.SESSION2MD_FROM = orig;
    }
  });

  test('flags override rc file', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 's2m-rc2-'));
    await writeFile(join(cwd, '.session2mdrc.json'), JSON.stringify({ noRedact: false }));
    const cfg = loadConfig({ noRedact: true }, cwd);
    assert.strictEqual(cfg.noRedact, true);
  });

  test('malformed rc file is ignored', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 's2m-rc3-'));
    await mkdir(join(cwd, 'sub'), { recursive: true });
    await writeFile(join(cwd, '.session2mdrc.json'), '{ not json');
    const cfg = loadConfig({}, cwd);
    assert.strictEqual(cfg.from, 'auto');
  });
});
