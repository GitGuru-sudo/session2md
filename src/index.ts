import { basename, extname, join, resolve } from 'node:path';
import { lstat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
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
import type {
  Adapter,
  ExportAllResult,
  ExportResult,
  ExportSessionOptions,
  ListSessionsOptions,
  Message,
  SessionRef,
  ToolId,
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
  enabled: boolean
): { messages: Message[]; count: number } {
  let count = 0;
  const redact = (text: string): string => {
    if (!enabled) return text;
    const result = redactPatterns(text);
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

async function exportRef(
  adapter: Adapter,
  session: SessionRef,
  options: ExportSessionOptions
): Promise<ExportResult> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const outPath = await validateOutput(options.out ?? 'CONVERSATION.md', {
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
    let entry = options.noCache === true ? null : await cache.find(session.path, outPath);
    if (entry !== null) {
      try {
        const offset = entry.offset;
        if (
          entry.redact !== redact ||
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
    const messageHash = (message: Message): string =>
      hash(
        JSON.stringify({ role: message.role, text: message.text, toolCalls: message.toolCalls })
      );
    let messageCount = entry?.messageCount ?? 0;
    let redactedCount = entry?.redactedCount ?? 0;
    let lastMessageHash = entry?.lastMessageHash;
    let writer: Awaited<ReturnType<typeof atomicWriter>> | undefined;
    const digest = createHash('sha256');
    const begin = async (): Promise<void> => {
      if (writer !== undefined || options.dryRun === true) return;
      writer = await atomicWriter(outPath);
      if (entry === null) {
        const header = `${MARKER}\n`;
        await writer.write(header);
        digest.update(header);
      } else {
        for await (const chunk of createReadStream(outPath)) {
          const buffer = chunk as Buffer;
          await writer.write(buffer);
          digest.update(buffer);
        }
      }
    };
    const consume = async (batch: Message[]): Promise<void> => {
      const redacted = redactMessages(batch, redact);
      redactedCount += redacted.count;
      const normalized = normalizeMessages(redacted.messages);
      const messages =
        normalized[0] !== undefined && messageHash(normalized[0]) === lastMessageHash
          ? normalized.slice(1)
          : normalized;
      if (messages.length === 0) return;
      messageCount += messages.length;
      lastMessageHash = messageHash(messages[messages.length - 1]);
      await begin();
      const markdown = '\n' + render(messages).slice(MARKER.length + 2);
      if (writer !== undefined) {
        await writer.write(markdown);
        digest.update(markdown);
      }
    };
    let result;
    let outHash = entry?.outHash;
    try {
      if (entry === null) await begin();
      result = await adapter
        .read(session, entry?.offset ?? 0, consume)
        .catch((error: unknown) => mapFsError(error, session.path));
      // Also support third-party adapters that return messages without using consume.
      await consume(result.messages);
      if (messageCount === 0 && (entry?.unparseable ?? 0) + result.unparseable > 0)
        throw new CorruptSessionError(
          `No readable conversation messages in ${session.path}; ${result.unparseable} unparseable lines`
        );
      if (writer !== undefined) {
        await writer.commit();
        outHash = digest.digest('hex');
      }
    } finally {
      await writer?.abort();
    }
    const skippedLines = (entry?.skipped ?? 0) + result.skipped;
    const unparseableLines = (entry?.unparseable ?? 0) + result.unparseable;
    const warnings = options.hook === true ? [] : gitWarnings(cwd, outPath);
    if (options.dryRun !== true) {
      if (options.noCache !== true) {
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
            schemaVersion: adapter.schemaVersion,
            skipped: skippedLines,
            unparseable: unparseableLines,
            redactedCount,
            lastMessageHash,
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
  const sessions = resolveSessions(options.from, cwd);
  if (options.merge === true) {
    if (options.out === undefined) throw new UsageError('--merge requires --out <file>');
    const outPath = await validateOutput(options.out, { ...options, cwd });
    const action = async (): Promise<ExportAllResult> => {
      await validateOutput(outPath, { ...options, cwd });
      const exports: ExportResult[] = [];
      const writer = options.dryRun === true ? undefined : await atomicWriter(outPath);
      try {
        await writer?.write(`${MARKER}\n\n# Session archive\n`);
        for (const { adapter, session } of sessions) {
          if (samePath(session.path, outPath))
            throw new UsageError('Output cannot replace the source session');
          await writer?.write(
            `\n## ${adapter.name}: ${basename(session.path).replace(/[\r\n]/g, ' ')}\n`
          );
          let messageCount = 0;
          let redactedCount = 0;
          let lastMessageHash: string | undefined;
          const consume = async (batch: Message[]): Promise<void> => {
            const redacted = redactMessages(batch, options.redact !== false);
            redactedCount += redacted.count;
            const normalized = normalizeMessages(redacted.messages);
            const fingerprint = (m: Message): string =>
              hash(JSON.stringify({ role: m.role, text: m.text, toolCalls: m.toolCalls }));
            const messages =
              normalized[0] !== undefined && fingerprint(normalized[0]) === lastMessageHash
                ? normalized.slice(1)
                : normalized;
            if (messages.length === 0) return;
            messageCount += messages.length;
            lastMessageHash = fingerprint(messages[messages.length - 1]);
            await writer?.write('\n' + render(messages).slice(MARKER.length + 2));
          };
          const result = await adapter
            .read(session, 0, consume)
            .catch((error: unknown) => mapFsError(error, session.path));
          await consume(result.messages);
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
        await writer?.commit();
      } finally {
        await writer?.abort();
      }
      return { outPath, exports, warnings: gitWarnings(cwd, outPath) };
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
        `${adapter.name}-${basename(session.path, '.jsonl').replace(/[^a-zA-Z0-9_-]/g, '-')}-${hash(session.path).slice(0, 10)}.md`
      ),
    }));
    // Preflight the entire archive before replacing any existing document.
    for (const target of targets)
      await validateOutput(target.out, {
        ...options,
        cwd,
        mkdir: options.mkdir === true || options.out === undefined,
      });
    const exports: ExportResult[] = [];
    for (const target of targets)
      exports.push(
        await exportRef(target.adapter, target.session, {
          ...options,
          cwd,
          out: target.out,
          mkdir: options.mkdir === true || options.out === undefined,
        })
      );
    const manifest = `${MARKER}\n\n# Session archive\n\n${exports.map((result) => `- [${basename(result.outPath)}](${encodeURIComponent(basename(result.outPath))}) — ${result.messageCount} messages`).join('\n')}\n`;
    if (options.dryRun !== true) await writeFileAtomic(indexPath, manifest);
    return { outPath, exports, warnings: exports.flatMap((result) => result.warnings) };
  };
  return options.dryRun === true ? action() : withFileLock(`${indexPath}.session2md.lock`, action);
}
