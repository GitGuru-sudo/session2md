import { validateOutput, writeFileAtomic } from './io.js';
import { listSessions } from './index.js';
import { normalizeMessages } from './core/normalize.js';
import { redactPatterns } from './core/redact.js';
import { findAdapter } from './adapters/registry.js';
import type { Message, RedactionRule, ToolId } from './types.js';

export async function pullRequestNotes(options: {
  cwd: string;
  from: ToolId | 'auto';
  out?: string;
  explicitOut?: boolean;
  redactionRules?: RedactionRule[];
}): Promise<{ content: string; filesTouched: string[] }> {
  const [session] = await listSessions({ from: options.from, cwd: options.cwd });
  if (session === undefined) throw new Error('No project session found');
  const adapter = findAdapter(session.tool);
  if (adapter === undefined) throw new Error(`No adapter for ${session.tool}`);
  const prompts: string[] = [];
  const toolCounts = new Map<string, number>();
  const files = new Set<string>();
  const consume = (batch: Message[]): void => {
    for (const message of normalizeMessages(batch)) {
      if (message.role === 'user') {
        const redacted = redactPatterns(message.text, options.redactionRules).text;
        prompts.push(redacted.replace(/\s+/g, ' ').trim().slice(0, 120));
      }
      for (const call of message.toolCalls ?? []) {
        toolCounts.set(call.name, (toolCounts.get(call.name) ?? 0) + 1);
        if (call.filePath !== undefined)
          files.add(redactPatterns(call.filePath, options.redactionRules).text);
      }
    }
  };
  const result = await adapter.read(session, 0, async (messages) => consume(messages));
  consume(result.messages);
  const lines = [
    '<!-- session2md -->',
    '<details>',
    '<summary>Pull request session notes</summary>',
    '',
    '## User prompts',
    '',
    ...(prompts.length === 0
      ? ['No user prompts.']
      : prompts.map((prompt, index) => `${index + 1}. ${prompt}`)),
    '',
    '## Tool calls',
    '',
    ...(toolCounts.size === 0
      ? ['No tool calls.']
      : [...toolCounts.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, count]) => `- ${name}: ${count}`)),
  ];
  const filesTouched = [...files].sort();
  if (filesTouched.length > 0)
    lines.push('', '## Files touched', '', ...filesTouched.map((path) => `- ${path}`));
  lines.push('', '</details>', '');
  const content = lines.join('\n');
  if (options.out !== undefined) {
    const path = await validateOutput(options.out, {
      cwd: options.cwd,
      explicitOut: options.explicitOut,
      force: false,
    });
    await writeFileAtomic(path, content);
  }
  return { content, filesTouched };
}
