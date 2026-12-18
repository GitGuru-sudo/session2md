import type { Message } from '../types.js';

export function normalizeMessages(messages: Message[]): Message[] {
  const out: Message[] = [];
  let last: Message | undefined;
  for (const m of messages) {
    if (m.role !== 'user' && m.role !== 'assistant') {
      continue;
    }
    const text = m.text == null ? '' : String(m.text);
    if (text.length === 0 && (m.toolCalls?.length ?? 0) === 0) continue;
    if (
      last !== undefined &&
      last.role === m.role &&
      last.text === text &&
      JSON.stringify(last.toolCalls) === JSON.stringify(m.toolCalls)
    ) {
      continue;
    }
    out.push({ role: m.role, text, ts: m.ts, toolCalls: m.toolCalls });
    last = out[out.length - 1];
  }
  return out;
}
