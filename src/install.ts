import { readFile, mkdir, lstat } from 'node:fs/promises';
import { dirname, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeHome, codexHome } from './locations.js';
import { errorCode, writeFileAtomic, mapFsError } from './io.js';
import { UsageError } from './errors.js';
import { withFileLock } from './lock.js';
import { SKILL_CONTENT } from './skill-content.js';

const OWNER = '<!-- session2md -->';
const TOML_OWNER = '# session2md notify';
const hookEntry = fileURLToPath(new URL('./hook.js', import.meta.url));

export interface InstallOptions {
  from?: string;
  dryRun?: boolean;
  force?: boolean;
}

export interface InstallResult {
  paths: string[];
  changed: string[];
  warnings: string[];
}

function tools(from: string | undefined): Array<'claude' | 'codex'> {
  if (from === undefined || from === 'auto') return ['claude', 'codex'];
  if (from === 'claude' || from === 'codex') return [from];
  throw new UsageError('Installation supports --from claude or --from codex');
}

async function existing(path: string): Promise<string | undefined> {
  try {
    const stat = await lstat(path);
    if (stat.isSymbolicLink() || !stat.isFile())
      throw new UsageError(`Refusing non-regular installation target: ${path}`);
    return await readFile(path, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    mapFsError(error, path);
  }
}

interface Change {
  path: string;
  content: string;
  before: string | undefined;
}

async function ensureSafeDirectories(path: string): Promise<void> {
  const absolute = resolve(path);
  const root = parse(absolute).root;
  let current = root;
  for (const part of relative(root, absolute).split(sep).filter(Boolean)) {
    current = join(current, part);
    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory())
        throw new UsageError(`Refusing unsafe installation directory: ${current}`);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
      await mkdir(current);
    }
  }
}

async function apply(changes: Change[], dryRun: boolean): Promise<InstallResult> {
  const changed = changes.filter((change) => change.content !== change.before);
  if (!dryRun) {
    for (const change of changed) await ensureSafeDirectories(dirname(change.path));
    for (const change of changed) {
      await ensureSafeDirectories(dirname(change.path));
      await withFileLock(`${change.path}.session2md.lock`, async () => {
        if ((await existing(change.path)) !== change.before)
          throw new UsageError(
            `Settings changed during installation: ${change.path}. Run the command again.`
          );
        if (change.before !== undefined) {
          const backup = `${change.path}.session2md.bak`;
          if ((await existing(backup)) === undefined) await writeFileAtomic(backup, change.before);
        }
        await writeFileAtomic(change.path, change.content);
      });
    }
  }
  return {
    paths: changes.map((change) => change.path),
    changed: changed.map((change) => change.path),
    warnings: [],
  };
}

export async function installCommands(options: InstallOptions = {}): Promise<InstallResult> {
  const changes: Change[] = [];
  for (const tool of tools(options.from)) {
    const path =
      tool === 'claude'
        ? join(claudeHome(), 'commands', 'document.md')
        : join(codexHome(), 'prompts', 'document.md');
    const before = await existing(path);
    if (before !== undefined && !before.includes(OWNER) && options.force !== true)
      throw new UsageError(
        `Refusing to replace your command: ${path}. Use --force after reviewing it.`
      );
    const frontmatter = tool === 'claude' ? 'disable-model-invocation: true\n' : '';
    const content = `---\ndescription: Export this project conversation to Markdown\n${frontmatter}---\n${OWNER}\n\nRun the local shell command \`session2md --from ${tool}\` in the current project directory. Report the resulting output path. The command reads local session files; do not summarize or reconstruct the conversation.\n`;
    changes.push({ path, before, content });
  }
  const skillPath = join(claudeHome(), 'skills', 'session2md', 'SKILL.md');
  const skillBefore = await existing(skillPath);
  if (skillBefore !== undefined && !skillBefore.includes(OWNER) && options.force !== true)
    throw new UsageError(
      `Refusing to replace your skill: ${skillPath}. Use --force after reviewing it.`
    );
  changes.push({ path: skillPath, before: skillBefore, content: SKILL_CONTENT });
  const result = await apply(changes, options.dryRun === true);
  if (tools(options.from).includes('codex'))
    result.warnings.push(
      'Codex custom prompts are deprecated. Restart Codex and invoke /prompts:document; Claude uses /document.'
    );
  return result;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new UsageError(
      `Invalid ${label}; expected a JSON object. Repair it before installing hooks.`
    );
  return value as Record<string, unknown>;
}

function claudeSettings(before: string | undefined): string {
  let settings: Record<string, unknown> = {};
  if (before !== undefined) {
    try {
      settings = record(JSON.parse(before), 'Claude settings');
    } catch (error) {
      if (error instanceof UsageError) throw error;
      throw new UsageError(
        'Claude settings.json contains invalid JSON. Repair it before installing hooks.'
      );
    }
  }
  const hooks = settings.hooks === undefined ? {} : record(settings.hooks, 'Claude hooks');
  for (const event of ['Stop', 'SessionEnd']) {
    const groups = hooks[event] ?? [];
    if (!Array.isArray(groups)) throw new UsageError(`Claude hooks.${event} must be an array`);
    const preserved = groups
      .map((value: unknown) => {
        const group = record(value, `Claude ${event} matcher`);
        if (!Array.isArray(group.hooks))
          throw new UsageError(`Claude ${event} matcher requires hooks[]`);
        const handlers = group.hooks.filter((handler: unknown) => {
          const item = record(handler, 'Claude hook handler');
          return !(
            item.type === 'command' &&
            typeof item.command === 'string' &&
            (item.command.includes('session2md --hook') ||
              item.command.includes('session2md-hook') ||
              (item.command.includes('hook.js') &&
                item.command.includes(' claude') &&
                item.command.includes('session2md')) ||
              (Array.isArray(item.args) &&
                item.args.some(
                  (arg: unknown) =>
                    typeof arg === 'string' &&
                    (arg === hookEntry || /(?:^|[/\\])session2md[/\\].*hook\.js$/.test(arg))
                )))
          );
        });
        return { ...group, hooks: handlers };
      })
      .filter((group) => group.hooks.length > 0);
    hooks[event] = [
      ...preserved,
      {
        hooks: [
          { type: 'command', command: process.execPath, args: [hookEntry, 'claude'], timeout: 5 },
        ],
      },
    ];
  }
  return JSON.stringify({ ...settings, hooks }, null, 2) + '\n';
}

/** Locate top-level statements without mistaking multiline strings/arrays for tables. */
function statements(text: string): Array<{ start: number; end: number; text: string }> {
  const result: Array<{ start: number; end: number; text: string }> = [];
  let start = 0,
    depth = 0,
    quote = '',
    triple = false,
    comment = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (comment) {
      if (ch !== '\n') continue;
      comment = false;
    } else if (quote.length > 0) {
      if (quote === '"' && ch === '\\') {
        i++;
        continue;
      }
      if (triple ? text.slice(i, i + 3) === quote.repeat(3) : ch === quote) {
        if (triple) i += 2;
        quote = '';
        triple = false;
      }
      continue;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      triple = text.slice(i, i + 3) === ch.repeat(3);
      if (triple) i += 2;
      continue;
    } else if (ch === '#') comment = true;
    else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
    if (depth < 0)
      throw new UsageError('Unbalanced Codex config.toml. Repair it before installing hooks.');
    if (ch === '\n' && depth === 0 && quote.length === 0) {
      result.push({ start, end: i + 1, text: text.slice(start, i + 1) });
      start = i + 1;
    }
  }
  if (quote.length > 0 || depth !== 0)
    throw new UsageError('Unterminated value in Codex config.toml');
  if (start < text.length) result.push({ start, end: text.length, text: text.slice(start) });
  return result;
}

/** Parse only notify's documented string array; leave all other TOML byte-for-byte. */
function notifyArray(input: string): string[] {
  const values: string[] = [];
  let i = 0;
  const space = (): void => {
    while (i < input.length) {
      if (/\s/.test(input[i])) i++;
      else if (input[i] === '#') {
        while (i < input.length && input[i] !== '\n') i++;
      } else break;
    }
  };
  const fail = (): never => {
    throw new UsageError(
      'Codex notify must be an array of basic or literal strings. Keep your config unchanged and simplify notify before retrying.'
    );
  };
  space();
  if (input[i++] !== '[') fail();
  space();
  while (input[i] !== ']') {
    const quote = input[i++];
    if (quote !== '"' && quote !== "'") fail();
    const start = i - 1;
    while (i < input.length && input[i] !== quote) {
      if (input[i] === '\n' || input[i] === '\r') fail();
      if (quote === '"' && input[i] === '\\') i++;
      i++;
    }
    if (i >= input.length) fail();
    const raw = input.slice(start, ++i);
    try {
      values.push(quote === "'" ? raw.slice(1, -1) : String(JSON.parse(raw)));
    } catch {
      fail();
    }
    space();
    if (input[i] === ']') break;
    if (input[i++] !== ',') fail();
    space();
  }
  i++;
  space();
  if (i !== input.length) fail();
  return values;
}

function codexSettings(before = ''): string {
  let table = false;
  let found: ReturnType<typeof statements>[number] | undefined;
  for (const statement of statements(before)) {
    const text = statement.text.trim();
    if (text.startsWith('[')) table = true;
    if (table || text.startsWith('#') || text.length === 0) continue;
    if (/^(?:notify|"notify"|'notify')\s*=/.test(text)) {
      if (found !== undefined)
        throw new UsageError('Duplicate Codex notify keys; repair config.toml first');
      found = statement;
    } else if (/^(?:notify|"notify"|'notify')\s*\./.test(text))
      throw new UsageError('Unsupported dotted notify configuration; repair config.toml first');
  }
  let previous: string[] = [];
  if (found !== undefined) {
    previous = notifyArray(found.text.slice(found.text.indexOf('=') + 1));
    if (
      previous.some(
        (value) => value === hookEntry || /(?:^|[/\\])session2md[/\\].*hook\.js$/.test(value)
      )
    ) {
      const previousFlag = previous.indexOf('--previous');
      previous = previousFlag === -1 ? [] : (JSON.parse(previous[previousFlag + 1]) as string[]);
      if (!Array.isArray(previous) || !previous.every((value) => typeof value === 'string'))
        throw new UsageError('Invalid saved Codex notifier command');
    }
  }
  const command = [
    process.execPath,
    hookEntry,
    'codex',
    ...(previous.length === 0 ? [] : ['--previous', JSON.stringify(previous)]),
  ];
  const newline = before.includes('\r\n') ? '\r\n' : '\n';
  const assignment = `notify = ${JSON.stringify(command)}${newline}`;
  return found === undefined
    ? `${TOML_OWNER}${newline}${assignment}${before}`
    : before.slice(0, found.start) + assignment + before.slice(found.end);
}

export async function installHooks(options: InstallOptions = {}): Promise<InstallResult> {
  const changes: Change[] = [];
  // Plan every edit before writing anything, so malformed settings fail safely.
  for (const tool of tools(options.from)) {
    const path = resolve(
      tool === 'claude' ? join(claudeHome(), 'settings.json') : join(codexHome(), 'config.toml')
    );
    const before = await existing(path);
    changes.push({
      path,
      before,
      content: tool === 'claude' ? claudeSettings(before) : codexSettings(before),
    });
  }
  return apply(changes, options.dryRun === true);
}
