import { lstat, readdir, readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { errorCode, mapFsError } from './io.js';
import { REDACTION_PATTERNS } from './core/redact.js';
import { PermissionError, UsageError } from './errors.js';
import type { RedactionRule } from './types.js';

const ALLOWED = new Set(['.md', '.json', '.jsonl', '.txt']);
const MAX_BYTES = 8 * 1024 * 1024;

export interface AuditFinding {
  file: string;
  line: number;
  rule: string;
  matchLength: number;
}

export interface AuditResult {
  findings: AuditFinding[];
  warnings: string[];
}

export async function auditPaths(
  paths: string[],
  customRules: RedactionRule[] = []
): Promise<AuditResult> {
  if (paths.length === 0) throw new UsageError('Usage: audit <path...> [--json]');
  const files = new Set<string>();
  const warnings: string[] = [];
  const walk = async (path: string): Promise<void> => {
    let stat;
    try {
      stat = await lstat(path);
    } catch (error) {
      if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR')
        throw new UsageError(`Audit path does not exist: ${path}`);
      mapFsError(error, path);
    }
    if (stat.isSymbolicLink()) {
      warnings.push(`Skipped symlink: ${path}`);
      return;
    }
    if (stat.isDirectory()) {
      let children: string[];
      try {
        children = await readdir(path);
      } catch (error) {
        mapFsError(error, path);
      }
      for (const child of children) await walk(resolve(path, child));
      return;
    }
    if (!stat.isFile() || !ALLOWED.has(extname(path).toLowerCase())) return;
    if (stat.size > MAX_BYTES) {
      warnings.push(`Skipped file over 8 MB: ${path}`);
      return;
    }
    files.add(resolve(path));
  };
  for (const path of paths) await walk(resolve(path));
  const findings: AuditFinding[] = [];
  for (const file of [...files].sort()) {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if (errorCode(error) === 'EACCES' || errorCode(error) === 'EPERM')
        throw new PermissionError(`Permission denied: ${file}`);
      mapFsError(error, file);
    }
    const patterns = [
      ...REDACTION_PATTERNS.map((pattern) => ({
        name: pattern.name,
        source: pattern.re.source,
        flags: pattern.re.flags,
      })),
      ...customRules.map((rule) => ({ name: rule.name, source: rule.pattern, flags: rule.flags })),
    ];
    for (const pattern of patterns) {
      const re = new RegExp(pattern.source, pattern.flags);
      let match: RegExpExecArray | null;
      while ((match = re.exec(text)) !== null) {
        const line = text.slice(0, match.index).split('\n').length;
        findings.push({ file, line, rule: pattern.name, matchLength: match[0].length });
        if (match[0].length === 0) re.lastIndex++;
      }
    }
  }
  findings.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule)
  );
  return { findings, warnings };
}
