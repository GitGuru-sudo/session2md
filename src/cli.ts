#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { access, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import {
  exportSession,
  exportSessions,
  listIndexedSessions,
  listSessions,
  searchSessions,
} from './index.js';
import { Session2mdError, UsageError } from './errors.js';
import { debugEnabled, hookEnabledFromEnv, loadConfig } from './config.js';
import { cleanupTempFiles } from './io.js';
import { SessionCache } from './cache.js';
import { ADAPTERS } from './adapters/registry.js';
import { installCommands, installHooks } from './install.js';
import { hookLogPath, lastHookLogLines, logHookError } from './hook-log.js';
import { claudeHome, sessionLocations } from './locations.js';
import { offerGitignore } from './gitignore.js';
import { sinceTimestamp } from './filters.js';
import { watchSession } from './watch.js';
import { archiveSessions, verifyArchive } from './archive.js';
import { auditPaths } from './audit.js';
import { pullRequestNotes } from './pr.js';
import type { ExportResult, ResolvedConfig } from './types.js';

const VERSION = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;
const VALUE_FLAGS = new Set(['from', 'out', 'since', 'format', 'context']);
const BOOL_FLAGS = new Set([
  'all',
  'list',
  'json',
  'quiet',
  'verbose',
  'dryRun',
  'debug',
  'noCache',
  'noRedact',
  'version',
  'help',
  'merge',
  'mkdir',
  'force',
  'hook',
  'stdout',
  'copy',
  'toc',
  'redactReport',
  'regex',
]);
const LONG_FLAGS = [
  'from',
  'out',
  'all',
  'list',
  'json',
  'quiet',
  'verbose',
  'dry-run',
  'debug',
  'no-cache',
  'no-redact',
  'version',
  'help',
  'merge',
  'mkdir',
  'force',
  'hook',
  'stdout',
  'copy',
  'since',
  'format',
  'toc',
  'redact-report',
  'regex',
  'context',
];
const COMMANDS = [
  'document',
  'list',
  'search',
  'archive',
  'audit',
  'pr',
  'doctor',
  'cache',
  'completion',
  'install',
  'install-hooks',
];
const SUPPORTED_FROM = [
  'auto',
  ...ADAPTERS.filter((adapter) => adapter.supported !== false).map((adapter) => adapter.name),
];
const HELP = `session2md — your coding conversations, saved as Markdown

Usage: session2md [command] [flags]
       document [flags]

Commands:
  document             Export the newest session for this project (default)
  list [--json]        List indexed exported sessions, newest first
  search <query>       Search indexed Markdown exports
  archive [verify]     Create or verify a redacted Markdown archive
  audit <path...>      Scan files for redaction findings
  pr                   Print collapsed notes from the latest project session
  doctor               Inspect detected tools, config, and cache location
  cache clear          Clear the local export cache
  completion <shell>   Print bash, zsh, or fish completions
  install              Install Claude /document and Codex /prompts:document
  install-hooks        Auto-save using Claude Stop/SessionEnd and Codex notify
  watch                Continuously export the newest project session

Flags:
  --from <tool>        ${SUPPORTED_FROM.join(', ')}
  --out <path>         Output file (default: ./CONVERSATION.md)
  --all                Export all project sessions with an index.md manifest
  --merge              With --all --out <file>, create one Markdown archive
  --since <value>      Filter by 7d, 24h, 2w, or YYYY-MM-DD
  --regex              Treat a search query as a regular expression
  --context <n>        Search context lines, from 0 to 10
  --stdout             Print Markdown without writing or caching
  --copy               Copy the export to the system clipboard
  --format <format>    Write Markdown or structured JSON
  --toc                Add a Contents list with links to user messages
  watch [--from] [--out] [--quiet] Watch the newest session for changes
  --list               List project sessions
  --mkdir              Create missing output directories
  --force              Replace an existing file without the session2md marker
  --json               Print machine-readable results
  --quiet              Suppress informational output and warnings
  --verbose            Print export/cache diagnostics to stderr
  --dry-run            Preview without creating files or directories
  --no-cache           Read the session from the beginning; do not update cache
  --no-redact          Preserve credentials verbatim
  --redact-report      Print custom redaction counts after export/archive
  --debug              Show error stack traces (also DEBUG=session2md)
  --hook               Export to .session2md/last.md; paths stay inside cwd
  --version, -v        Print version
  --help, -h           Print help

Examples:
  document
  session2md list --json
  session2md search "authentication error" --from claude
  session2md search "build.*error" --regex --context 2
  session2md archive
  session2md archive verify --json
  session2md audit . --json
  session2md pr
  session2md --from codex --out ./chat.md
  session2md --all
  session2md --all --merge --out ./archive.md
  session2md --json doctor

Claude Code and Codex are supported.
No network calls, LLM calls, or telemetry.
Secret redaction is enabled by default.
`;

export function copyToClipboard(
  content: string,
  commands: ReadonlyArray<readonly [string, readonly string[]]> = process.platform === 'win32'
    ? [['clip', []]]
    : process.platform === 'darwin'
      ? [['pbcopy', []]]
      : [
          ['wl-copy', []],
          ['xclip', ['-selection', 'clipboard']],
          ['xsel', ['--clipboard', '--input']],
        ]
): boolean {
  for (const [commandName, commandArgs] of commands) {
    const result = spawnSync(commandName, [...commandArgs], {
      input: content,
      windowsHide: true,
      timeout: 5000,
    });
    if (result.error === undefined && result.status === 0) return true;
  }
  return false;
}

export function parseArgs(argv: string[]): {
  command: string;
  flags: Record<string, string | boolean>;
  args: string[];
} {
  const flags: Record<string, string | boolean> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      rest.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h' || arg === '-v') {
      flags[arg === '-h' ? 'help' : 'version'] = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const equal = arg.indexOf('=');
      const name = arg
        .slice(2, equal === -1 ? undefined : equal)
        .replace(/-([a-z])/g, (_, char: string) => char.toUpperCase());
      if (VALUE_FLAGS.has(name)) {
        const value = equal === -1 ? argv[++i] : arg.slice(equal + 1);
        if (value === undefined || value.length === 0 || (equal === -1 && value.startsWith('-')))
          throw new UsageError(`--${name} requires a value`);
        flags[name] = value;
      } else if (BOOL_FLAGS.has(name)) {
        const value = equal === -1 ? 'true' : arg.slice(equal + 1);
        if (value !== 'true' && value !== 'false')
          throw new UsageError(`${arg} expects true or false`);
        flags[name] = value === 'true';
      } else throw new UsageError(`Unknown flag: ${arg}`);
      continue;
    }
    if (arg.startsWith('-')) throw new UsageError(`Unknown flag: ${arg}`);
    rest.push(arg);
  }
  return { command: rest.shift() ?? 'document', flags, args: rest };
}

export async function run(argv: string[]): Promise<number> {
  let config: ResolvedConfig | undefined;
  let debug =
    debugEnabled() || argv.slice(2).some((arg) => arg === '--debug' || arg === '--debug=true');
  // Detect hook mode before parsing can fail, preserving CLI precedence over the environment.
  let hook = hookEnabledFromEnv();
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') break;
    if (arg === '--from' || arg === '--out') {
      i++;
      continue;
    }
    if (arg === '--hook' || arg === '--hook=true') hook = true;
    else if (arg === '--hook=false') hook = false;
  }
  try {
    const parsed = parseArgs(argv.slice(2));
    hook = typeof parsed.flags.hook === 'boolean' ? parsed.flags.hook : hookEnabledFromEnv();
    debug ||= parsed.flags.debug === true;
    if (parsed.flags.version === true) {
      console.log(VERSION);
      return 0;
    }
    if (parsed.flags.help === true) {
      console.log(HELP);
      return 0;
    }
    config = loadConfig(parsed.flags);
    debug ||= config.debug;
    if (config.merge && !config.all) throw new UsageError('--merge requires --all');
    if (config.list && config.all) throw new UsageError('Choose --list or --all');
    if (config.format !== 'markdown' && config.format !== 'json')
      throw new UsageError('--format must be markdown or json');
    if (config.since !== undefined) {
      sinceTimestamp(config.since);
      if (parsed.command === 'document' && !config.all && !config.list)
        throw new UsageError('--since requires --all, list, or search');
    }
    if (config.stdout && config.all && !config.merge)
      throw new UsageError('--stdout with --all requires --merge');
    if (config.stdout && config.format === 'json')
      throw new UsageError('--stdout cannot be combined with --format json');
    if (config.format === 'json' && config.merge)
      throw new UsageError('--format json cannot be used with --merge');
    if (config.copy && config.all && !config.merge)
      throw new UsageError('--copy with --all requires --merge');
    return await dispatch(parsed.command, parsed.args, config);
  } catch (error) {
    if (config?.hook ?? hook) {
      await logHookError(error);
      return 0;
    }
    const message =
      error instanceof Error
        ? debug
          ? (error.stack ?? error.message)
          : error.message
        : String(error);
    console.error(message);
    return error instanceof Session2mdError ? error.exitCode : 1;
  }
}

async function dispatch(command: string, args: string[], config: ResolvedConfig): Promise<number> {
  if (command === 'watch') {
    if (config.all) throw new UsageError('watch does not support --all');
    if (args.length > 0) throw new UsageError('watch does not accept positional arguments');
    if (
      config.merge ||
      config.stdout ||
      config.format !== 'markdown' ||
      config.copy ||
      config.since !== undefined
    )
      throw new UsageError('watch supports only --from, --out, and --quiet');
    return await watchSession({
      from: config.from,
      cwd: process.cwd(),
      out: config.out,
      quiet: config.quiet,
      explicitOut: config.explicitOut,
      redactionRules: config.redactionRules,
    });
  }
  if (command === 'archive') {
    if (args[0] === 'verify') {
      if (args.length > 1) throw new UsageError('Usage: archive verify [--out <dir>] [--json]');
      const result = await verifyArchive(process.cwd(), config.out, config.explicitOut);
      if (config.json) console.log(JSON.stringify(result, null, 2));
      else if (!config.quiet)
        console.log(
          result.clean ? 'Archive is clean.' : `Archive issues: ${JSON.stringify(result)}`
        );
      return result.clean ? 0 : 1;
    }
    if (args.length > 0)
      throw new UsageError('Usage: archive [--from <tool>] [--out <dir>] [--since <value>]');
    const entries = await archiveSessions({
      cwd: process.cwd(),
      from: config.from,
      out: config.out,
      since: config.since,
      explicitOut: config.explicitOut,
      redactionRules: config.redactionRules,
    });
    if (config.redactReport) {
      const root = resolve(process.cwd(), config.out ?? '.session2md/archive');
      for (const rule of config.redactionRules) {
        const marker = `[REDACTED:${rule.name}]`;
        let count = 0;
        for (const entry of entries)
          count += (await readFile(join(root, entry.exportPath), 'utf8')).split(marker).length - 1;
        console.error(`Redacted ${rule.name}: ${count}`);
      }
    }
    if (config.json) console.log(JSON.stringify({ sessions: entries }, null, 2));
    else if (!config.quiet) console.log(`Archived ${entries.length} sessions.`);
    return 0;
  }
  if (command === 'audit') {
    const result = await auditPaths(args, config.redactionRules);
    if (config.json) console.log(JSON.stringify(result, null, 2));
    else {
      for (const finding of result.findings)
        console.log(
          `${finding.file}:${finding.line}: ${finding.rule} (${finding.matchLength} chars)`
        );
      for (const warning of result.warnings) console.error(`Warning: ${warning}`);
      if (result.findings.length === 0 && result.warnings.length === 0 && !config.quiet)
        console.log('No findings.');
    }
    return result.findings.length > 0 ? 6 : 0;
  }
  if (command === 'pr') {
    if (args.length > 0) throw new UsageError('Usage: pr [--from <tool>] [--out <file>]');
    const result = await pullRequestNotes({
      cwd: process.cwd(),
      from: config.from,
      out: config.out,
      explicitOut: config.explicitOut,
      redactionRules: config.redactionRules,
    });
    if (config.out === undefined) console.log(result.content);
    else if (!config.quiet) console.log(config.out);
    if (result.filesTouched.length === 0)
      console.error(
        'Files touched omitted: this session has no exposed file_path values in tool calls.'
      );
    return 0;
  }
  if (command === 'list') {
    if (args.length > 0) throw new UsageError('list does not accept positional arguments');
    const sessions = await listIndexedSessions({
      cwd: process.cwd(),
      out: config.out,
      from: config.from,
      since: config.since,
    });
    if (config.json) console.log(JSON.stringify(sessions, null, 2));
    else if (!config.quiet) {
      console.log('TOOL\tSTARTED\tMESSAGES\tTITLE\tEXPORT');
      for (const session of sessions)
        console.log(
          `${session.tool}\t${session.startedAt}\t${session.messageCount}\t${session.title}\t${session.exportPath}`
        );
    }
    return 0;
  }
  if (command === 'search') {
    if (args.length !== 1 || args[0].trim().length === 0)
      throw new UsageError('Usage: search <query> [--from <tool>] [--json]');
    const matches = await searchSessions(args[0], {
      cwd: process.cwd(),
      out: config.out,
      from: config.from,
      since: config.since,
      regex: config.regex,
      context: config.context,
    });
    if (config.json) console.log(JSON.stringify(matches, null, 2));
    else if (matches.length === 0) console.error(`No matches for ${JSON.stringify(args[0])}`);
    else if (!config.quiet)
      for (const match of matches) {
        for (const line of match.before ?? [])
          console.log(`${match.file}:${line.line}- ${line.text}`);
        console.log(`${match.file}:${match.line}: ${match.snippet}`);
        for (const line of match.after ?? [])
          console.log(`${match.file}:${line.line}- ${line.text}`);
      }
    return matches.length === 0 ? 3 : 0;
  }
  if (command === 'document') {
    if (args.length > 0) throw new UsageError(`Unexpected argument: ${args[0]}`);
    if (config.list) {
      const found = await listSessions({ from: config.from });
      const sessions =
        config.since === undefined
          ? found
          : found.filter(
              (session) =>
                (session.startedAt ?? session.mtimeMs) >= sinceTimestamp(config.since ?? '')
            );
      if (config.json) console.log(JSON.stringify(sessions, null, 2));
      else if (!config.quiet)
        for (const session of sessions)
          console.log(`${session.tool}\t${session.path}\t${session.mtimeMs}`);
      return 0;
    }
    const options = {
      ...config,
      redact: !config.noRedact,
      redactionRules: config.redactionRules,
      dryRun: config.dryRun || config.stdout,
    };
    const result = config.all ? await exportSessions(options) : await exportSession(options);
    const results: ExportResult[] = 'exports' in result ? result.exports : [result];
    if (config.redactReport) {
      const counts = Object.fromEntries(config.redactionRules.map((rule) => [rule.name, 0]));
      for (const item of results) {
        const content = item.content ?? (await readFile(item.outPath, 'utf8'));
        for (const rule of config.redactionRules)
          counts[rule.name] =
            (counts[rule.name] ?? 0) + content.split(`[REDACTED:${rule.name}]`).length - 1;
      }
      for (const [name, count] of Object.entries(counts))
        console.error(`Redacted ${name}: ${count}`);
    }
    if (config.stdout) console.log(result.content ?? '');
    else if (config.json) console.log(JSON.stringify(result, null, 2));
    else if (!config.quiet)
      console.log(`${config.dryRun ? '[dry-run] would write ' : ''}${result.outPath}`);
    if (!config.quiet && !config.stdout) {
      const unparseable = results.reduce((sum, item) => sum + item.unparseableLines, 0);
      if (unparseable > 0) console.error(`skipped ${unparseable} unparseable lines`);
      for (const warning of new Set(result.warnings)) console.error(`Warning: ${warning}`);
      if (config.verbose)
        for (const item of results)
          console.error(
            `${item.tool}: ${item.messageCount} messages; ${item.cached ? 'incremental cache' : 'full read'}; ${item.redactedCount} redactions`
          );
      if (!config.json && !config.dryRun && !config.hook) {
        const paths = results
          .filter((item) => item.warnings.some((warning) => warning.includes('not gitignored')))
          .map((item) => item.outPath);
        if (config.merge && result.warnings.some((warning) => warning.includes('not gitignored')))
          paths.push(result.outPath);
        await offerGitignore(process.cwd(), [...new Set(paths)]);
      }
    }
    if (config.copy) {
      const content = result.content ?? (await readFile(result.outPath, 'utf8'));
      if (!copyToClipboard(content))
        console.error('Warning: no available clipboard command; export was still written.');
    }
    return 0;
  }
  if (command === 'doctor') {
    if (args.length > 0) throw new UsageError('doctor does not accept positional arguments');
    const locations = sessionLocations();
    const tools = await Promise.all(
      ADAPTERS.map(async (adapter) => {
        const path = locations[adapter.name];
        let readable = false;
        let detected = false;
        let error: string | undefined;
        try {
          detected = adapter.detect();
          await access(path, constants.R_OK);
          readable = true;
        } catch (err) {
          error = err instanceof Error ? err.message : String(err);
        }
        return {
          name: adapter.name,
          path,
          readable,
          detected,
          error,
          schemaVersion: adapter.schemaVersion,
          supported: adapter.supported !== false,
        };
      })
    );
    let claudeRetention: { settingsPath: string; status: string; cleanupPeriodDays?: number };
    const settingsPath = join(claudeHome(), 'settings.json');
    try {
      const settings = JSON.parse(await readFile(settingsPath, 'utf8')) as unknown;
      if (settings === null || typeof settings !== 'object' || Array.isArray(settings))
        throw new Error('settings.json must contain a JSON object');
      const value = (settings as Record<string, unknown>).cleanupPeriodDays;
      claudeRetention =
        value === undefined
          ? { settingsPath, status: 'unset' }
          : { settingsPath, status: 'set', cleanupPeriodDays: Number(value) };
    } catch (error) {
      claudeRetention = {
        settingsPath,
        status: `unreadable or invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const codexSessions =
      ADAPTERS.find((adapter) => adapter.name === 'codex')?.list('', undefined) ?? [];
    const codex = {
      sessionCount: codexSessions.length,
      oldestSessionDate:
        codexSessions.length === 0
          ? null
          : new Date(Math.min(...codexSessions.map((session) => session.mtimeMs))).toISOString(),
    };
    const report = {
      node: process.version,
      cwd: process.cwd(),
      tools,
      retention: {
        claude: claudeRetention,
        codex,
        inspectedSettings: 'user-level only; managed and project settings are not inspected',
        suggestion:
          'Consider setting cleanupPeriodDays to a large value such as 3650; 0 is rejected by recent versions.',
      },
      config,
      cache: new SessionCache().file,
      hookLog: { path: hookLogPath(), lines: await lastHookLogLines() },
    };
    if (config.json) console.log(JSON.stringify(report, null, 2));
    else if (!config.quiet) {
      console.log(
        `session2md ${VERSION} · Node ${report.node}\nProject: ${report.cwd}\nCache: ${report.cache}`
      );
      for (const tool of report.tools)
        console.log(
          `${tool.name}: ${tool.path}; ${tool.readable ? 'readable' : 'not readable'}; ${tool.detected ? 'detected' : 'not detected'}; ${tool.supported ? 'supported' : 'planned'}; schema ${tool.schemaVersion}`
        );
      console.log(
        `Claude retention: ${claudeRetention.status === 'unset' ? 'cleanupPeriodDays unset; default is 30 days; Claude Code deletes transcripts older than this at startup, so older sessions are lost unless archived' : claudeRetention.status === 'set' ? `cleanupPeriodDays: ${claudeRetention.cleanupPeriodDays}` : claudeRetention.status}`
      );
      console.log(
        'Managed/project settings are not inspected. Consider setting cleanupPeriodDays to a large value such as 3650; 0 is rejected by recent versions.'
      );
      console.log(
        `Codex sessions: ${codex.sessionCount}; oldest session date: ${codex.oldestSessionDate ?? 'none'}`
      );
      console.log(`Config: ${JSON.stringify(config)}`);
      console.log(`Hook log: ${report.hookLog.path}`);
      for (const line of report.hookLog.lines) console.log(line);
    }
    return 0;
  }
  if (command === 'cache') {
    if (args.length !== 1 || args[0] !== 'clear') throw new UsageError('Usage: cache clear');
    if (!config.dryRun) await new SessionCache().clear();
    if (config.json)
      console.log(JSON.stringify({ cleared: !config.dryRun, cache: new SessionCache().file }));
    else if (!config.quiet)
      console.log(config.dryRun ? '[dry-run] would clear session cache' : 'Session cache cleared');
    return 0;
  }
  if (command === 'completion') {
    if (args.length !== 1 || !['bash', 'zsh', 'fish'].includes(args[0]))
      throw new UsageError('Usage: completion <bash|zsh|fish>');
    console.log(completion(args[0]));
    return 0;
  }
  if (command === 'install' || command === 'install-hooks') {
    if (args.length > 0) throw new UsageError(`${command} does not accept positional arguments`);
    const result = await (command === 'install' ? installCommands(config) : installHooks(config));
    if (config.json) console.log(JSON.stringify(result, null, 2));
    else if (!config.quiet)
      for (const path of result.paths) console.log(`${config.dryRun ? '[dry-run] ' : ''}${path}`);
    if (!config.quiet) for (const warning of result.warnings) console.error(`Warning: ${warning}`);
    return 0;
  }
  throw new UsageError(`Unknown command: ${command}`);
}

function completion(shell: string): string {
  const words = [...COMMANDS, ...LONG_FLAGS.map((flag) => `--${flag}`), ...SUPPORTED_FROM, 'clear'];
  if (shell === 'bash')
    return `_session2md() { COMPREPLY=( $(compgen -W '${words.join(' ')}' -- "\${COMP_WORDS[COMP_CWORD]}") ); }\ncomplete -F _session2md session2md document`;
  if (shell === 'zsh') return `#compdef session2md document\n_arguments '*: :(${words.join(' ')})'`;
  return ['session2md', 'document']
    .flatMap((bin) => [
      ...COMMANDS.map((cmd) => `complete -c ${bin} -f -a '${cmd}'`),
      `complete -c ${bin} -f -a '${SUPPORTED_FROM.join(' ')}'`,
      ...LONG_FLAGS.map(
        (flag) => `complete -c ${bin} -l ${flag}${VALUE_FLAGS.has(flag) ? ' -r' : ''}`
      ),
    ])
    .join('\n');
}

function isMain(): boolean {
  if (process.argv[1] === undefined) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  process.once('SIGINT', () => {
    cleanupTempFiles();
    process.exit(process.argv.some((arg) => arg === '--hook' || arg === '--hook=true') ? 0 : 130);
  });
  process.once('SIGTERM', () => {
    cleanupTempFiles();
    process.exit(process.argv.some((arg) => arg === '--hook' || arg === '--hook=true') ? 0 : 143);
  });
  process.once('exit', cleanupTempFiles);
  void run(process.argv).then((code) => {
    process.exitCode = code;
  });
}
