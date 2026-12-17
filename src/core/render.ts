import type { Message } from "../types.js";

export function render(messages: Message[]): string {
  const blocks: string[] = [];
  for (const m of messages) {
    blocks.push(`## ${m.role === "user" ? "User" : "Assistant"}`);
    blocks.push("");
    if (m.toolCalls && m.toolCalls.length > 0) {
      for (const tc of m.toolCalls) {
        const target = tc.target ? ` - ${tc.target}` : "";
        blocks.push(`[tool: ${tc.name}${target}]`);
      }
    } else if (m.text.length > 0) {
      blocks.push(m.text);
    }
    blocks.push("");
  }
  return blocks.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}
