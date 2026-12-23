import type { Message } from '../types.js';

export function render(messages: Message[], userAnchorStart?: number): string {
  const blocks: string[] = ['<!-- session2md -->'];
  let userAnchor = userAnchorStart ?? 0;
  for (const m of messages) {
    if (
      m.text.length === 0 &&
      (m.toolCalls?.length ?? 0) === 0 &&
      !(userAnchorStart !== undefined && m.role === 'user')
    )
      continue;
    const parts = [`## ${m.role === 'user' ? 'User' : 'Assistant'}`];
    if (m.text.length > 0) parts.push(m.text);
    if (m.toolCalls !== undefined && m.toolCalls.length > 0) {
      const tools: string[] = [];
      for (const tc of m.toolCalls) {
        const target =
          tc.target === undefined || tc.target === ''
            ? ''
            : ` - ${tc.target.replace(/[\r\n]+/g, ' ')}`;
        tools.push(`[tool: ${tc.name.replace(/[\r\n]+/g, ' ')}${target}]`);
      }
      parts.push(tools.join('\n'));
    }
    const anchor = userAnchorStart !== undefined && m.role === 'user'
      ? `<a id=user-${userAnchor++}></a>\n`
      : '';
    blocks.push(`${anchor}${parts.join('\n\n')}`);
  }
  return blocks.join('\n\n') + '\n';
}
