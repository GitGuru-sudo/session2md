import {
  createReadStream,
  lstatSync,
  realpathSync,
  readdirSync,
  unlinkSync,
  constants,
} from 'node:fs';
import { open, rename, unlink, lstat, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { PermissionError, SessionNotFoundError, UsageError } from './errors.js';
import type { Message, ReadResult, SessionRef, ToolId } from './types.js';

export const MARKER = '<!-- session2md -->';
export const MAX_LINE_BYTES = 8 * 1024 * 1024;
const activeTemps = new Set<string>();
const exitCleanups = new Set<() => void>();

export function registerExitCleanup(cleanup: () => void): () => void {
  exitCleanups.add(cleanup);
  return () => {
    exitCleanups.delete(cleanup);
  };
}

export function cleanupTempFiles(): void {
  for (const path of activeTemps) {
    try {
      unlinkSync(path);
    } catch {
      /* Already removed or unavailable. */
    }
  }
  activeTemps.clear();
  for (const cleanup of exitCleanups) cleanup();
  exitCleanups.clear();
}

export function errorCode(error: unknown): string | undefined {
  return error !== null && typeof error === 'object' && 'code' in error
    ? String(error.code)
    : undefined;
}

export function mapFsError(error: unknown, path: string): never {
  const code = errorCode(error);
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
    throw new PermissionError(`Permission denied: ${path}`);
  if (code === 'ENOENT') throw new SessionNotFoundError(`File not found: ${path}`);
  throw error;
}

export function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

export function isDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return false;
    mapFsError(error, path);
  }
}

export function samePath(a: string, b: string): boolean {
  const normalize = (path: string): string => {
    let absolute = resolve(path);
    try {
      absolute = realpathSync(absolute);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'ENOTDIR') mapFsError(error, path);
    }
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  };
  return normalize(a) === normalize(b);
}

/** Skip symlinks, including symlinked directories, throughout the walk. */
export function listJsonlFiles(root: string, tool: ToolId, recursive = true): SessionRef[] {
  if (!isDirectory(root)) return [];
  const boundary = realpathSync(root);
  const refs: SessionRef[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      try {
        if (entry.isSymbolicLink()) continue;
        if (!isWithin(boundary, realpathSync(path))) continue;
        if (entry.isDirectory() && recursive) walk(path);
        else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
          const st = lstatSync(path);
          if (st.isFile())
            refs.push({
              tool,
              path,
              mtimeMs: st.mtimeMs,
              startedAt: st.birthtimeMs,
              size: st.size,
            });
        }
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') mapFsError(error, path);
      }
    }
  };
  try {
    walk(root);
  } catch (error) {
    mapFsError(error, root);
  }
  return refs.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path));
}

export interface LineRecord {
  line: string;
  offset: number;
}

/** Reads a fixed snapshot, counts bytes, and never buffers an unbounded line. */
export async function* streamRecords(filePath: string, start = 0): AsyncGenerator<LineRecord> {
  let stream;
  try {
    const st = await lstat(filePath);
    if (!st.isFile() || st.isSymbolicLink())
      throw new UsageError(`Session is not a regular file: ${filePath}`);
    if (st.size <= start) return;
    stream = createReadStream(filePath, { start, end: st.size - 1 });
    let parts: Buffer[] = [];
    let length = 0;
    let oversized = false;
    let position = start;
    for await (const value of stream) {
      const chunk = value as Buffer;
      let begin = 0;
      while (begin < chunk.length) {
        const newline = chunk.indexOf(0x0a, begin);
        const end = newline === -1 ? chunk.length : newline;
        const part = chunk.subarray(begin, end);
        length += part.length;
        if (length > MAX_LINE_BYTES) {
          oversized = true;
          parts = [];
        } else if (!oversized) parts.push(part);
        position += end - begin + (newline === -1 ? 0 : 1);
        if (newline !== -1) {
          const line = oversized
            ? '\0'
            : Buffer.concat(parts, length).toString('utf8').replace(/\r$/, '');
          yield { line, offset: position };
          parts = [];
          length = 0;
          oversized = false;
        }
        begin = end + (newline === -1 ? 0 : 1);
      }
    }
  } catch (error) {
    mapFsError(error, filePath);
  } finally {
    stream?.destroy();
  }
}

export async function* streamLines(filePath: string, start = 0): AsyncGenerator<string> {
  for await (const record of streamRecords(filePath, start)) yield record.line;
}

export async function readMessages(
  filePath: string,
  parse: (obj: Record<string, unknown>) => Message | null,
  start = 0,
  consume?: (messages: Message[]) => Promise<void>
): Promise<ReadResult> {
  const result: ReadResult = { messages: [], skipped: 0, unparseable: 0, offset: start };
  let batchBytes = 0;
  for await (const { line, offset } of streamRecords(filePath, start)) {
    result.offset = offset;
    try {
      const obj: unknown = JSON.parse(line);
      if (obj === null || typeof obj !== 'object' || Array.isArray(obj))
        throw new SyntaxError('Expected an event object');
      const message = parse(obj as Record<string, unknown>);
      if (message === null) result.skipped++;
      else {
        result.messages.push(message);
        batchBytes += line.length;
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      result.unparseable++;
    }
    if (consume !== undefined && (result.messages.length >= 64 || batchBytes >= 1024 * 1024)) {
      await consume(result.messages);
      result.messages = [];
      batchBytes = 0;
    }
  }
  if (consume !== undefined && result.messages.length > 0) {
    await consume(result.messages);
    result.messages = [];
  }
  return result;
}

export interface OutputPolicy {
  cwd: string;
  explicitOut?: boolean;
  hook?: boolean;
  mkdir?: boolean;
  force?: boolean;
  dryRun?: boolean;
  directory?: boolean;
}

async function existingStat(path: string): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    mapFsError(error, path);
  }
}

export async function validateOutput(input: string, policy: OutputPolicy): Promise<string> {
  try {
    return await validateOutputPath(input, policy);
  } catch (error) {
    mapFsError(error, input);
  }
}

async function validateOutputPath(input: string, policy: OutputPolicy): Promise<string> {
  if (input.includes('\0') || input.length === 0)
    throw new UsageError('Output path must be nonempty and contain no NUL bytes');
  const expanded =
    input === '~' ? homedir() : /^~[/\\]/.test(input) ? join(homedir(), input.slice(2)) : input;
  const target = resolve(policy.cwd, expanded);
  const restricted = policy.explicitOut !== true || policy.hook === true;
  let ancestor = dirname(target);
  while ((await existingStat(ancestor)) === undefined) {
    const parent = dirname(ancestor);
    if (parent === ancestor) throw new UsageError(`No existing parent for ${target}`);
    ancestor = parent;
  }
  if (restricted) {
    const root = realpathSync(policy.cwd);
    const realTarget = resolve(realpathSync(ancestor), relative(ancestor, target));
    if (!isWithin(root, realTarget))
      throw new UsageError(`Output must remain inside the working directory: ${target}`);
  }
  const st = await existingStat(target);
  if (st !== undefined) {
    if (st.isSymbolicLink()) throw new UsageError(`Refusing symlink output: ${target}`);
    if (policy.directory === true ? !st.isDirectory() : !st.isFile())
      throw new UsageError(
        `Output is not a ${policy.directory === true ? 'directory' : 'regular file'}: ${target}`
      );
    if (policy.directory !== true && policy.force !== true) {
      const handle = await open(target, 'r').catch((error: unknown) => mapFsError(error, target));
      try {
        const prefix = Buffer.alloc(64 * 1024);
        const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
        const text = prefix.toString('utf8', 0, bytesRead);
        const frontmatterEnd = text.indexOf('\n---', 4);
        const quote = String.fromCharCode(34);
        const generated =
          text.startsWith(`${MARKER}\n`) ||
          (target.toLowerCase().endsWith('.json') &&
            text.startsWith(`{\n  ${quote}generator${quote}: ${quote}session2md${quote},`)) ||
          (text.startsWith('---\n') &&
            frontmatterEnd !== -1 &&
            (/^generator:\s*session2md\s*$/m.test(text.slice(4, frontmatterEnd)) ||
              text.slice(frontmatterEnd + 4).startsWith(`\n${MARKER}\n`)));
        if (!generated)
          throw new UsageError(
            `Refusing to overwrite an unmarked file: ${target}. Use --force to replace it.`
          );
      } finally {
        await handle.close();
      }
    }
  }
  if (!isDirectory(realpathSync(ancestor)))
    throw new UsageError(`Output parent is not a directory: ${ancestor}`);
  if (policy.directory === true) {
    if (st === undefined && policy.mkdir !== true)
      throw new UsageError(`Output directory does not exist: ${target}. Use --mkdir.`);
    if (policy.dryRun !== true && st === undefined)
      await mkdir(target, { recursive: true }).catch((error: unknown) => mapFsError(error, target));
  } else if (ancestor !== dirname(target)) {
    if (policy.mkdir !== true)
      throw new UsageError(`Output parent does not exist: ${dirname(target)}. Use --mkdir.`);
    if (policy.dryRun !== true)
      await mkdir(dirname(target), { recursive: true }).catch((error: unknown) =>
        mapFsError(error, target)
      );
  }
  return target;
}

/** Caller validates overwrite/path policy; temp files are exclusive and private. */
export async function writeFileAtomic(path: string, content: string): Promise<void> {
  const tmp = join(dirname(path), `.session2md-${process.pid}-${randomUUID()}.tmp`);
  activeTemps.add(tmp);
  try {
    const handle = await open(
      tmp,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      0o600
    );
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmp, path);
  } catch (error) {
    mapFsError(error, path);
  } finally {
    await unlink(tmp).catch(() => {});
    activeTemps.delete(tmp);
  }
}

/** A bounded-memory atomic writer; abort always removes its private temp file. */
export async function atomicWriter(path: string): Promise<{
  write: (content: string | Buffer) => Promise<void>;
  patch: (position: number, content: string | Buffer) => Promise<void>;
  commit: () => Promise<void>;
  abort: () => Promise<void>;
}> {
  const tmp = join(dirname(path), `.session2md-${process.pid}-${randomUUID()}.tmp`);
  const handle = await open(tmp, 'wx', 0o600).catch((error: unknown) => mapFsError(error, path));
  activeTemps.add(tmp);
  let closed = false;
  const close = async (): Promise<void> => {
    if (!closed) {
      closed = true;
      await handle.close();
    }
  };
  return {
    write: async (content) => {
      await handle.writeFile(content);
    },
    patch: async (position, content) => {
      const buffer = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
      await handle.write(buffer, 0, buffer.length, position);
    },
    commit: async () => {
      await handle.sync();
      await close();
      await rename(tmp, path).catch((error: unknown) => mapFsError(error, path));
      activeTemps.delete(tmp);
    },
    abort: async () => {
      await close();
      await unlink(tmp).catch(() => {});
      activeTemps.delete(tmp);
    },
  };
}
