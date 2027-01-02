import { basename, extname, join, resolve } from 'node:path';
import { lstat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { redactPatterns } from './core/redact.js';
import { normalizeMessages } from './core/normalize.js';
import { render } from './core/render.js';
import { ADAPTERS, findAdapter, detectAll } from './adapters/registry.js';
import {
  CorruptSessionError,
  SessionNotFoundError,
  UsageError,
  UnsupportedFormatError,
} from './errors.js';
import {
  errorCode,
  MARKER,
  isWithin,
  isDirectory,
  samePath,
  mapFsError,
  validateOutput,
  writeFileAtomic,
  atomicWriter,
} from './io.js';
import { SessionCache, hash, hashFile, tailHash } from './cache.js';
import { withFileLock } from './lock.js';
import { sinceTimestamp } from './filters.js';
import {
  readExportMetadata,
  readSessionIndex,
  sessionIndexPath,
  searchIndexedSessions,
} from './session-index.js';
import type { IndexedSession, SearchMatch } from './session-index.js';
import type {
  Adapter,
  ExportAllResult,
  ExportResult,
  ExportSessionOptions,
  ListSessionsOptions,
  Message,
  SessionRef,
  ToolId,
  RedactionRule,
} from './types.js';

export * from './errors.js';
export type {
  ToolId,
  SessionRef,
  ExportResult,
  ExportAllResult,
  ExportSessionOptions,
  ListSessionsOptions,
  Message,
  RedactionRule,
} from './types.js';

export function adapterSchemaVersions(): Record<ToolId, number> {
  return Object.fromEntries(
    ADAPTERS.map((adapter) => [adapter.name, adapter.schemaVersion])
  ) as Record<ToolId, number>;
}

function resolveSessions(
  from: ToolId | 'auto' | undefined,
  cwd: string,
  latest = false
): Array<{ adapter: Adapter; session: SessionRef }> {
  if (from !== undefined && from !== 'auto' && findAdapter(from) === undefined)
    throw new UsageError(`Unknown tool: ${from}`);
  const adapters =
    from === undefined || from === 'auto'
      ? detectAll()
      : [findAdapter(from)].filter((a): a is Adapter => a !== undefined);
  for (const adapter of adapters)
    if (adapter.supported === false)
      throw new UnsupportedFormatError(
        `${adapter.name} adapter not implemented yet. Use --from claude or --from codex.`
      );
  const sessions = adapters
    .flatMap((adapter) =>
      adapter.list(cwd, latest ? 1 : undefined).map((session) => ({ adapter, session }))
    )
    .sort((a, b) => b.session.mtimeMs - a.session.mtimeMs);
  if (sessions.length === 0)
    throw new SessionNotFoundError(
      `No ${from ?? 'AI coding'} sessions found for cwd "${cwd}". Check --from, CLAUDE_CONFIG_DIR, or CODEX_HOME.`
    );
  return latest ? sessions.slice(0, 1) : sessions;
}

export async function listSessions(options: ListSessionsOptions = {}): Promise<SessionRef[]> {
  return resolveSessions(options.from, resolve(options.cwd ?? process.cwd())).map(
    ({ session }) => session
  );
}

function redactMessages(
  messages: Message[],
  enabled: boolean,
  rules: RedactionRule[] = []
): { messages: Message[]; count: number } {
  let count = 0;
  const redact = (text: string): string => {
    if (!enabled) return text;
    const result = redactPatterns(text, rules);
    count += result.count;
    return result.text;
  };
  const redacted = messages.map((message) => ({
    ...message,
    text: redact(message.text),
    toolCalls: message.toolCalls?.map((call) => ({
      name: redact(call.name),
      target: call.target === undefined ? undefined : redact(call.target),
    })),
  }));
  return { messages: redacted, count };
}

function gitWarnings(cwd: string, outPath: string): string[] {
  const repo = spawnSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 2000,
  });
  if (repo.status !== 0 || !isWithin(repo.stdout.trim(), outPath)) return [];
  const check = spawnSync('git', ['-C', cwd, 'check-ignore', '--quiet', '--', outPath], {
    windowsHide: true,
    timeout: 2000,
  });
  return check.status === 1
    ? [
        `Export is not gitignored: ${outPath}. Add it to .gitignore before committing conversations.`,
      ]
    : [];
}

const MESSAGE_COUNT_WIDTH = 20;

function frontmatter(
  tool: string,
  date: number,
  cwd: string,
  branch: string | undefined,
  redacted: boolean
): { text: string; countOffset: number } {
  const fields = [
    'generator: session2md',
    `tool: ${JSON.stringify(tool)}`,
    `date: ${JSON.stringify(new Date(date).toISOString())}`,
    `cwd: ${JSON.stringify(cwd)}`,
  ];
  if (branch !== undefined) fields.push(`branch: ${JSON.stringify(branch)}`);
  fields.push(`messages: ${' '.repeat(MESSAGE_COUNT_WIDTH)}`, `redacted: ${redacted}`);
  const text = `---\n${fields.join('\n')}\n---\n${MARKER}\n\n`;
  return {
    text,
    countOffset: Buffer.byteLength(text.slice(0, text.indexOf('messages: ') + 10)),
  };
}

function currentBranch(cwd: string): string | undefined {
  const result = spawnSync('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 2000,
  });
  return result.status === 0 ? result.stdout.trim() || undefined : undefined;
}

function messageCountPatch(count: number): string {
  const value = String(count);
  return `${value}${' '.repeat(Math.max(0, MESSAGE_COUNT_WIDTH - value.length))}`;
}

function contentsText(titles: string[], firstAnchor = 1): string {
  const lines = titles.map((title, index) => {
    const label = title.replace(/([\\[\]])/g, '\\$1');
    return `- [${label}](#user-${firstAnchor + index})`;
  });
  return `## Contents\n\n${lines.join('\n')}${lines.length > 0 ? '\n' : ''}\n`;
}

async function collectUserTitles(
  adapter: Adapter,
  session: SessionRef,
  redact: boolean,
  rules: RedactionRule[] = []
): Promise<string[]> {
  const titles: string[] = [];
  let lastMessageHash: string | undefined;
  const messageHash = (message: Message): string =>
    hash(JSON.stringify({ role: message.role, text: message.text, toolCalls: message.toolCalls }));
  const consume = async (batch: Message[]): Promise<void> => {
    const normalized = normalizeMessages(redactMessages(batch, redact, rules).messages);
    const messages =
      normalized[0] !== undefined && messageHash(normalized[0]) === lastMessageHash
        ? normalized.slice(1)
        : normalized;
    if (messages.length === 0) return;
    lastMessageHash = messageHash(messages[messages.length - 1]);
    for (const message of messages) {
      if (message.role !== 'user') continue;
      const title = message.text.replace(/\s+/g, ' ').trim().slice(0, 80);
      titles.push(title || `User message ${titles.length + 1}`);
    }
  };
  const result = await adapter.read(session, 0, consume);
  await consume(result.messages);
  return titles;
}

async function exportRef(
  adapter: Adapter,
  session: SessionRef,
  options: ExportSessionOptions
): Promise<ExportResult> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const defaultName = options.format === 'json' ? 'CONVERSATION.json' : 'CONVERSATION.md';
  if (options.format === 'json' && extname(options.out ?? defaultName).toLowerCase() !== '.json')
    throw new UsageError('--format json requires a .json output path');
  const outPath = await validateOutput(options.out ?? defaultName, {
    ...options,
    cwd,
    mkdir: options.mkdir === true || (options.hook === true && options.out === undefined),
  });
  if (samePath(session.path, outPath))
    throw new UsageError('Output cannot replace the source session');
  const action = async (): Promise<ExportResult> => {
    // Revalidate under the output lock to protect cooperating exporters.
    await validateOutput(outPath, { ...options, cwd });
    const cache = new SessionCache();
    const redact = options.redact !== false;
    const redactionRulesHash = hash(JSON.stringify(options.redactionRules ?? []));
    const tocEnabled = options.toc === true && options.format !== 'json';
    let entry =
      options.noCache === true || options.format === 'json' || options.stdout === true || tocEnabled
        ? null
        : await cache.find(session.path, outPath);
    const messagesOutput: Message[] = [];
    const textOutput: string[] = [];
    if (entry !== null) {
      try {
        const offset = entry.offset;
        if (
          entry.redact !== redact ||
          entry.redactionRulesHash !== redactionRulesHash ||
          entry.toc !== tocEnabled ||
          entry.schemaVersion !== adapter.schemaVersion ||
          typeof offset !== 'number' ||
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          offset > session.size ||
          ![entry.skipped, entry.unparseable, entry.redactedCount].every(
            (n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
          ) ||
          (entry.messageCount > 0 && typeof entry.lastMessageHash !== 'string') ||
          entry.tailHash !== (await tailHash(session.path, offset))
        )
          entry = null;
        else {
          if ((await hashFile(outPath)) !== entry.outHash) entry = null;
        }
      } catch {
        entry = null;
      }
    }
    const contents = tocEnabled
      ? contentsText(await collectUserTitles(adapter, session, redact, options.redactionRules))
      : '';
    const messageHash = (message: Message): string =>
      hash(
        JSON.stringify({ role: message.role, text: message.text, toolCalls: message.toolCalls })
      );
    let messageCount = entry?.messageCount ?? 0;
    let redactedCount = entry?.redactedCount ?? 0;
    let lastMessageHash = entry?.lastMessageHash;
    let writer: Awaited<ReturnType<typeof atomicWriter>> | undefined;
    let countOffset = 0;
    let startTime: number | undefined;
    let userMessageIndex = 1;
    const begin = async (): Promise<void> => {
      if (writer !== undefined || options.dryRun === true || options.format === 'json') return;
      writer = await atomicWriter(outPath);
      if (entry === null) {
        const header = frontmatter(
          adapter.name,
          startTime ?? session.startedAt ?? session.mtimeMs,
          session.cwd ?? cwd,
          currentBranch(session.cwd ?? cwd),
          redact
        );
        countOffset = header.countOffset;
        await writer.write(header.text + contents);
      } else {
        for await (const chunk of createReadStream(outPath)) {
          const buffer = chunk as Buffer;
          await writer.write(buffer);
        }
      }
    };
    const consume = async (batch: Message[]): Promise<void> => {
      const redacted = redactMessages(batch, redact, options.redactionRules);
      redactedCount += redacted.count;
      const normalized = normalizeMessages(redacted.messages);
      const messages =
        normalized[0] !== undefined && messageHash(normalized[0]) === lastMessageHash
          ? normalized.slice(1)
          : normalized;
      if (messages.length === 0) return;
      if (options.format === 'json') messagesOutput.push(...messages);
      if (entry === null && startTime === undefined)
        startTime = messages.find(
          (message) => message.ts !== undefined && Number.isFinite(message.ts)
        )?.ts;
      messageCount += messages.length;
      lastMessageHash = messageHash(messages[messages.length - 1]);
      await begin();
      const markdown =
        (entry === null && messageCount === messages.length ? '' : '\n') +
        render(messages, tocEnabled ? userMessageIndex : undefined).slice(MARKER.length + 2);
      if (tocEnabled)
        userMessageIndex += messages.filter((message) => message.role === 'user').length;
      if (options.stdout === true) textOutput.push(markdown);
      if (writer !== undefined) {
        await writer.write(markdown);
      }
    };
    let result;
    let outHash = entry?.outHash;
    try {
      result = await adapter
        .read(session, entry?.offset ?? 0, consume)
        .catch((error: unknown) => mapFsError(error, session.path));
      // Also support third-party adapters that return messages without using consume.
      await consume(result.messages);
      if (messageCount === 0 && (entry?.unparseable ?? 0) + result.unparseable > 0)
        throw new CorruptSessionError(
          `No readable conversation messages in ${session.path}; ${result.unparseable} unparseable lines`
        );
      if (options.stdout === true && options.format !== 'json') {
        const header = frontmatter(
          adapter.name,
          startTime ?? session.startedAt ?? session.mtimeMs,
          session.cwd ?? cwd,
          currentBranch(session.cwd ?? cwd),
          redact
        );
        textOutput.unshift(header.text + contents);
      } else if (entry === null && writer === undefined && options.format !== 'json') await begin();
      if (options.format === 'json') {
        const header = {
          generator: 'session2md',
          tool: adapter.name,
          date: new Date(startTime ?? session.startedAt ?? session.mtimeMs).toISOString(),
          cwd: session.cwd ?? cwd,
          branch: currentBranch(session.cwd ?? cwd),
          messages: messagesOutput,
          redacted: redact,
        };
        const content = `${JSON.stringify(header, null, 2)}\n`;
        if (options.stdout === true) textOutput.push(content);
        else if (options.dryRun !== true) await writeFileAtomic(outPath, content);
      }
      if (writer !== undefined) {
        if (entry !== null) {
          countOffset = frontmatter(
            adapter.name,
            session.startedAt ?? session.mtimeMs,
            session.cwd ?? cwd,
            currentBranch(session.cwd ?? cwd),
            redact
          ).countOffset;
        }
        await writer.patch(countOffset, messageCountPatch(messageCount));
        await writer.commit();
        outHash = await hashFile(outPath);
      }
    } finally {
      await writer?.abort();
    }
    const skippedLines = (entry?.skipped ?? 0) + result.skipped;
    const unparseableLines = (entry?.unparseable ?? 0) + result.unparseable;
    const warnings = options.hook === true ? [] : gitWarnings(cwd, outPath);
    if (options.dryRun !== true) {
      if (options.noCache !== true && options.format !== 'json' && options.stdout !== true) {
        try {
          const stat = await lstat(session.path);
          await cache.set({
            path: session.path,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            messageCount,
            title: session.title,
            offset: result.offset,
            tailHash: await tailHash(session.path, result.offset),
            outPath,
            outHash,
            redact,
            redactionRulesHash,
            schemaVersion: adapter.schemaVersion,
            skipped: skippedLines,
            unparseable: unparseableLines,
            redactedCount,
            lastMessageHash,
            toc: tocEnabled,
          });
        } catch {
          warnings.push('Export succeeded; session cache could not be updated.');
        }
      }
    }
    return {
      outPath,
      messageCount,
      skippedLines,
      unparseableLines,
      redactedCount,
      cached: entry !== null,
      tool: adapter.name,
      session,
      warnings,
      ...(options.stdout === true ? { content: textOutput.join('') } : {}),
    };
  };
  return options.dryRun === true ? action() : withFileLock(`${outPath}.session2md.lock`, action);
}

export async function exportSession(options: ExportSessionOptions = {}): Promise<ExportResult> {
  if (options.all === true) throw new UsageError('Use exportSessions() to export all sessions');
  const [{ adapter, session }] = resolveSessions(
    options.from,
    resolve(options.cwd ?? process.cwd()),
    true
  );
  return exportRef(adapter, session, {
    ...options,
    out: options.out ?? (options.hook === true ? '.session2md/last.md' : undefined),
    mkdir: options.mkdir === true || (options.hook === true && options.out === undefined),
  });
}

export async function exportSessions(options: ExportSessionOptions = {}): Promise<ExportAllResult> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const allSessions = resolveSessions(options.from, cwd);
  const sessions =
    options.since === undefined
      ? allSessions
      : allSessions.filter(
          ({ session }) =>
            (session.startedAt ?? session.mtimeMs) >= sinceTimestamp(options.since ?? '')
        );
  if (sessions.length === 0)
    throw new SessionNotFoundError(`No sessions found since ${options.since}.`);
  if (options.merge === true) {
    if (options.out === undefined) throw new UsageError('--merge requires --out <file>');
    const outPath = await validateOutput(options.out, { ...options, cwd });
    const action = async (): Promise<ExportAllResult> => {
      await validateOutput(outPath, { ...options, cwd });
      const archiveContents =
        options.toc === true
          ? contentsText(
              (
                await Promise.all(
                  sessions.map(({ adapter, session }) =>
                    collectUserTitles(
                      adapter,
                      session,
                      options.redact !== false,
                      options.redactionRules
                    )
                  )
                )
              ).flat()
            )
          : '';
      const archiveHeading =
        options.toc === true ? `# Session archive\n\n${archiveContents}` : '# Session archive\n';
      const exports: ExportResult[] = [];
      const writer = options.dryRun === true ? undefined : await atomicWriter(outPath);
      const stdoutParts: string[] = [];
      const write = async (text: string): Promise<void> => {
        if (options.stdout === true) stdoutParts.push(text);
        await writer?.write(text);
      };
      const header = frontmatter(
        'archive',
        sessions[0]?.session.mtimeMs ?? Date.now(),
        cwd,
        currentBranch(cwd),
        options.redact !== false
      );
      let headerWritten = false;
      let userMessageIndex = 1;
      try {
        for (const { adapter, session } of sessions) {
          if (samePath(session.path, outPath))
            throw new UsageError('Output cannot replace the source session');
          let messageCount = 0;
          let redactedCount = 0;
          let lastMessageHash: string | undefined;
          let sectionWritten = false;
          const consume = async (batch: Message[]): Promise<void> => {
            const redacted = redactMessages(
              batch,
              options.redact !== false,
              options.redactionRules
            );
            redactedCount += redacted.count;
            const normalized = normalizeMessages(redacted.messages);
            const fingerprint = (m: Message): string =>
              hash(JSON.stringify({ role: m.role, text: m.text, toolCalls: m.toolCalls }));
            const messages =
              normalized[0] !== undefined && fingerprint(normalized[0]) === lastMessageHash
                ? normalized.slice(1)
                : normalized;
            if (messages.length === 0) return;
            if (!headerWritten) {
              const sessionHeader = frontmatter(
                'archive',
                messages.find((message) => message.ts !== undefined && Number.isFinite(message.ts))
                  ?.ts ?? session.mtimeMs,
                cwd,
                currentBranch(cwd),
                options.redact !== false
              );
              await write(`${sessionHeader.text}${archiveHeading}`);
              headerWritten = true;
            }
            if (!sectionWritten) {
              await write(
                `\n## ${adapter.name}: ${basename(session.path).replace(/[\r\n]/g, ' ')}\n`
              );
              sectionWritten = true;
            }
            messageCount += messages.length;
            lastMessageHash = fingerprint(messages[messages.length - 1]);
            await write(
              '\n' +
                render(messages, options.toc === true ? userMessageIndex : undefined).slice(
                  MARKER.length + 2
                )
            );
            if (options.toc === true)
              userMessageIndex += messages.filter((message) => message.role === 'user').length;
          };
          const result = await adapter
            .read(session, 0, consume)
            .catch((error: unknown) => mapFsError(error, session.path));
          await consume(result.messages);
          if (!sectionWritten && !headerWritten) {
            await write(`${header.text}${archiveHeading}`);
            headerWritten = true;
          }
          if (messageCount === 0 && result.unparseable > 0)
            throw new CorruptSessionError(`No readable conversation messages in ${session.path}`);
          exports.push({
            outPath,
            messageCount,
            skippedLines: result.skipped,
            unparseableLines: result.unparseable,
            redactedCount,
            cached: false,
            tool: adapter.name,
            session,
            warnings: [],
          });
        }
        const totalMessages = exports.reduce((total, item) => total + item.messageCount, 0);
        if (options.stdout === true && stdoutParts.length > 0) {
          const text = stdoutParts.join('');
          const offset = header.countOffset;
          stdoutParts.splice(
            0,
            stdoutParts.length,
            `${text.slice(0, offset)}${messageCountPatch(totalMessages)}${text.slice(offset + 20)}`
          );
        } else await writer?.patch(header.countOffset, messageCountPatch(totalMessages));
        await writer?.commit();
      } finally {
        await writer?.abort();
      }
      return {
        outPath,
        exports,
        warnings: options.stdout === true ? [] : gitWarnings(cwd, outPath),
        ...(options.stdout === true ? { content: stdoutParts.join('') } : {}),
      };
    };
    return options.dryRun === true ? action() : withFileLock(`${outPath}.session2md.lock`, action);
  }
  if (
    options.out !== undefined &&
    extname(options.out).length > 0 &&
    !isDirectory(resolve(cwd, options.out))
  )
    throw new UsageError('--all --out <file> requires --merge; otherwise provide a directory');
  const outPath = await validateOutput(options.out ?? '.session2md/exports', {
    ...options,
    cwd,
    directory: true,
    mkdir: options.mkdir === true || options.out === undefined,
  });
  const indexPath = await validateOutput(join(outPath, 'index.md'), {
    ...options,
    cwd,
    mkdir: options.mkdir === true || options.out === undefined,
  });
  const sessionIndexFile = sessionIndexPath(cwd, options.out);
  const action = async (): Promise<ExportAllResult> => {
    await validateOutput(indexPath, {
      ...options,
      cwd,
      mkdir: options.mkdir === true || options.out === undefined,
    });
    const targets = sessions.map(({ adapter, session }) => ({
      adapter,
      session,
      out: join(
        outPath,
        `${adapter.name}-${basename(session.path, '.jsonl').replace(/[^a-zA-Z0-9_-]/g, '-')}-${hash(session.path).slice(0, 10)}.${options.format === 'json' ? 'json' : 'md'}`
      ),
    }));
    await validateOutput(sessionIndexFile, {
      ...options,
      cwd,
      force: true,
      mkdir: options.mkdir === true || options.out === undefined,
    });
    const existingIndex = await readSessionIndex(
      sessionIndexFile,
      cwd,
      options.explicitOut === true
    );
    const previous = new Map(existingIndex.sessions.map((entry) => [entry.id, entry]));
    const warnings = existingIndex.corrupt
      ? [`Corrupt session index at ${sessionIndexFile}; rebuilding it.`]
      : [];
    // Preflight the entire archive before replacing any existing document.
    for (const target of targets)
      await validateOutput(target.out, {
        ...options,
        cwd,
        mkdir: options.mkdir === true || options.out === undefined,
      });
    const exports: ExportResult[] = [];
    const indexEntries: IndexedSession[] = [];
    for (const target of targets) {
      const id = hash(`${target.adapter.name}\0${target.session.path}`);
      const previousEntry = previous.get(id);
      let exportExists = false;
      try {
        const stat = await lstat(target.out);
        exportExists = stat.isFile() && !stat.isSymbolicLink();
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error;
      }
      const unchanged =
        previousEntry !== undefined &&
        previousEntry.mtime === target.session.mtimeMs &&
        previousEntry.size === target.session.size &&
        previousEntry.redactionRulesHash === hash(JSON.stringify(options.redactionRules ?? [])) &&
        previousEntry.exportPath === target.out &&
        exportExists;
      const result = unchanged
        ? {
            outPath: target.out,
            messageCount: previousEntry.messageCount,
            skippedLines: 0,
            unparseableLines: 0,
            redactedCount: 0,
            cached: true,
            warnings: [],
            tool: target.adapter.name,
            session: target.session,
          }
        : await exportRef(target.adapter, target.session, {
            ...options,
            cwd,
            out: target.out,
            mkdir: options.mkdir === true || options.out === undefined,
          });
      exports.push(result);
      if (options.dryRun !== true) {
        const metadata = unchanged
          ? { title: previousEntry.title, startedAt: previousEntry.startedAt }
          : await readExportMetadata(target.out);
        indexEntries.push({
          id,
          tool: target.adapter.name,
          title: metadata.title,
          cwd: target.session.cwd ?? cwd,
          startedAt:
            metadata.startedAt ??
            new Date(target.session.startedAt ?? target.session.mtimeMs).toISOString(),
          messageCount: result.messageCount,
          sourcePath: target.session.path,
          mtime: target.session.mtimeMs,
          size: target.session.size,
          exportPath: target.out,
          redactionRulesHash: hash(JSON.stringify(options.redactionRules ?? [])),
        });
      }
    }
    const manifestHeader = frontmatter(
      'archive',
      exports[0]?.session.startedAt ?? exports[0]?.session.mtimeMs ?? Date.now(),
      cwd,
      currentBranch(cwd),
      options.redact !== false
    );
    const manifestCountOffset = manifestHeader.text.indexOf('messages: ') + 10;
    const manifestText =
      manifestHeader.text.slice(0, manifestCountOffset) +
      messageCountPatch(exports.reduce((total, item) => total + item.messageCount, 0)) +
      manifestHeader.text.slice(manifestCountOffset + MESSAGE_COUNT_WIDTH);
    const manifest = `${manifestText}# Session archive\n\n${exports.map((result) => `- [${basename(result.outPath)}](${encodeURIComponent(basename(result.outPath))}) — ${result.messageCount} messages`).join('\n')}\n`;
    if (options.dryRun !== true) {
      await writeFileAtomic(indexPath, manifest);
      await writeFileAtomic(
        sessionIndexFile,
        JSON.stringify({ version: 1, sessions: indexEntries }, null, 2) + '\n'
      );
    }
    return {
      outPath,
      exports,
      warnings: [...warnings, ...exports.flatMap((result) => result.warnings)],
    };
  };
  return options.dryRun === true ? action() : withFileLock(`${indexPath}.session2md.lock`, action);
}

export async function listIndexedSessions(
  options: {
    cwd?: string;
    out?: string;
    from?: ToolId | 'auto';
    since?: string;
  } = {}
): Promise<IndexedSession[]> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const path = sessionIndexPath(cwd, options.out);
  const index = await readSessionIndex(path, cwd, options.out !== undefined);
  return index.sessions
    .filter(
      (session) =>
        (options.from === undefined || options.from === 'auto' || session.tool === options.from) &&
        (options.since === undefined ||
          Date.parse(session.startedAt) >= sinceTimestamp(options.since))
    )
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

export async function searchSessions(
  query: string,
  options: {
    cwd?: string;
    out?: string;
    from?: ToolId | 'auto';
    since?: string;
    regex?: boolean;
    context?: number;
  } = {}
): Promise<SearchMatch[]> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const path = sessionIndexPath(cwd, options.out);
  const index = await readSessionIndex(path, cwd, options.out !== undefined);
  const sessions =
    options.since === undefined
      ? index.sessions
      : index.sessions.filter(
          (session) => Date.parse(session.startedAt) >= sinceTimestamp(options.since ?? '')
        );
  const matches = await searchIndexedSessions(sessions, query, options.from, path, options);
  return matches.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}
