import type { Message } from '../types.js';

export function render(messages: Message[]): string {
  const blocks: string[] = ['<!-- session2md -->'];
  for (const m of messages) {
    if (m.text.length === 0 && (m.toolCalls?.length ?? 0) === 0) continue;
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
    blocks.push(parts.join('\n\n'));
  }
  return blocks.join('\n\n') + '\n';
}
