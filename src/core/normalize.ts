import type { Message } from "../types.js";

export function normalizeMessages(messages: Message[]): Message[] {
  const out: Message[] = [];
  let last: Message | undefined;
  for (const m of messages) {
    if (m.role !== "user" && m.role !== "assistant") {
      continue;
    }
    const text = m.text == null ? "" : String(m.text);
    if (last && last.role === m.role && last.text === text) {
      continue;
    }
    out.push({ role: m.role, text, ts: m.ts, toolCalls: m.toolCalls });
    last = out[out.length - 1];
  }
  return out;
}
