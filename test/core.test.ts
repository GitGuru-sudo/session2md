import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMessages } from '../dist/core/normalize.js';
import { render } from '../dist/core/render.js';
import type { Message } from '../dist/types.js';

describe('normalizeMessages', () => {
  test('keeps user and assistant messages', () => {
    const msgs: Message[] = [
      { role: 'user', text: 'a' },
      { role: 'assistant', text: 'b' },
      { role: 'system', text: 'c' },
      { role: 'developer', text: 'd' },
    ];
    const out = normalizeMessages(msgs);
    assert.deepStrictEqual(
      out.map((m) => m.role),
      ['user', 'assistant']
    );
  });

  test('dedupes adjacent identical messages', () => {
    const msgs: Message[] = [
      { role: 'user', text: 'a' },
      { role: 'user', text: 'a' },
      { role: 'user', text: 'b' },
    ];
    assert.deepStrictEqual(
      normalizeMessages(msgs).map((m) => m.text),
      ['a', 'b']
    );
  });

  test('preserves non-adjacent duplicates', () => {
    const msgs: Message[] = [
      { role: 'user', text: 'a' },
      { role: 'assistant', text: 'b' },
      { role: 'user', text: 'a' },
    ];
    assert.deepStrictEqual(
      normalizeMessages(msgs).map((m) => m.text),
      ['a', 'b', 'a']
    );
  });
});

describe('render', () => {
  test('renders user and assistant blocks', () => {
    const msgs: Message[] = [
      { role: 'user', text: 'hi' },
      { role: 'assistant', text: 'hello!' },
    ];
    const out = render(msgs);
    assert.ok(out.includes('## User\n\nhi'));
    assert.ok(out.includes('## Assistant\n\nhello!'));
    assert.ok(out.endsWith('\n'));
  });

  test('renders tool calls as one line each', () => {
    const msgs: Message[] = [
      {
        role: 'assistant',
        text: '',
        toolCalls: [
          { name: 'Read', target: 'src/a.ts' },
          { name: 'exec', target: 'ls -la' },
        ],
      },
    ];
    const out = render(msgs);
    assert.ok(out.includes('[tool: Read - src/a.ts]'));
    assert.ok(out.includes('[tool: exec - ls -la]'));
    assert.ok(!out.includes('tool_use'));
  });

  test('empty input renders only the ownership marker', () => {
    assert.strictEqual(render([]), '<!-- session2md -->\n');
  });
});
