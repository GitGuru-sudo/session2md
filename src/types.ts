export type ToolId = 'claude' | 'codex' | 'gemini' | 'opencode' | 'cursor';

export interface Message {
  role: 'user' | 'assistant';
  text: string;
  ts?: number;
  toolCalls?: Array<{ name: string; target?: string; filePath?: string }>;
}

export interface RedactionRule {
  name: string;
  pattern: string;
  flags: string;
}

export interface SessionRef {
  tool: ToolId;
  path: string;
  mtimeMs: number;
  startedAt?: number;
  size: number;
  title?: string;
  cwd?: string;
}

export interface ReadResult {
  messages: Message[];
  skipped: number;
  unparseable: number;
  offset: number;
}

export interface Adapter {
  readonly name: ToolId;
  readonly schemaVersion: number;
  readonly supported?: boolean;
  detect(): boolean;
  list(cwd: string, limit?: number): SessionRef[];
  read(
    ref: SessionRef,
    start?: number,
    consume?: (messages: Message[]) => Promise<void>
  ): Promise<ReadResult>;
}

export interface ExportResult {
  outPath: string;
  messageCount: number;
  skippedLines: number;
  unparseableLines: number;
  redactedCount: number;
  cached: boolean;
  warnings: string[];
  tool: ToolId;
  session: SessionRef;
  content?: string;
}

export interface ListSessionsOptions {
  from?: ToolId | 'auto';
  cwd?: string;
}

export interface ExportSessionOptions {
  from?: ToolId | 'auto';
  cwd?: string;
  out?: string;
  redact?: boolean;
  dryRun?: boolean;
  all?: boolean;
  merge?: boolean;
  mkdir?: boolean;
  force?: boolean;
  noCache?: boolean;
  /** Only the CLI may opt into paths outside cwd for an explicit --out. */
  explicitOut?: boolean;
  hook?: boolean;
  since?: string;
  stdout?: boolean;
  format?: 'markdown' | 'json';
  toc?: boolean;
  redactionRules?: RedactionRule[];
}

export interface ExportAllResult {
  outPath: string;
  exports: ExportResult[];
  warnings: string[];
  content?: string;
}

export interface ResolvedConfig {
  from: ToolId | 'auto';
  all: boolean;
  list: boolean;
  out?: string;
  json: boolean;
  quiet: boolean;
  verbose: boolean;
  dryRun: boolean;
  debug: boolean;
  noCache: boolean;
  noRedact: boolean;
  merge: boolean;
  mkdir: boolean;
  force: boolean;
  hook: boolean;
  since?: string;
  stdout: boolean;
  copy: boolean;
  format: 'markdown' | 'json';
  toc: boolean;
  redactionRules: RedactionRule[];
  redactReport: boolean;
  regex: boolean;
  context?: number;
  explicitOut?: boolean;
}
