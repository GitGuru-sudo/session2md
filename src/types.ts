export type ToolId = 'claude' | 'codex' | 'gemini' | 'opencode' | 'cursor';

export interface Message {
  role: 'user' | 'assistant';
  text: string;
  ts?: number;
  toolCalls?: Array<{ name: string; target?: string }>;
}

export interface SessionRef {
  tool: ToolId;
  path: string;
  mtimeMs: number;
  size: number;
  title?: string;
  cwd?: string;
}

export interface ReadResult {
  messages: Message[];
  skipped: number;
}

export interface Adapter {
  readonly name: ToolId;
  readonly schemaVersion: number;
  detect(): boolean;
  list(cwd: string): SessionRef[];
  read(ref: SessionRef): Promise<ReadResult>;
}

export interface ExportResult {
  outPath: string;
  messageCount: number;
  skippedLines: number;
  tool: ToolId;
  session: SessionRef;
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
}
