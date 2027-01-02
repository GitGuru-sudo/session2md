import type { RedactionRule } from '../types.js';

export interface RedactionPattern {
  name: string;
  re: RegExp;
  replacement: string;
}

export const REDACTION_PATTERNS: RedactionPattern[] = [
  {
    name: 'private-key',
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacement:
      '-----BEGIN REDACTED PRIVATE KEY-----\n[REDACTED]\n-----END REDACTED PRIVATE KEY-----',
  },
  {
    name: 'jwt',
    re: /\b[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[JWT REDACTED]',
  },
  {
    name: 'bearer',
    re: /\bBearer\s+[A-Za-z0-9\-_.+/=]{8,}/gi,
    replacement: 'Bearer [REDACTED]',
  },
  {
    name: 'openai-sk',
    re: /\bsk-[A-Za-z0-9_-]{16,}\b/g,
    replacement: 'sk-[REDACTED]',
  },
  {
    name: 'github-ghp',
    re: /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
    replacement: 'ghp_[REDACTED]',
  },
  {
    name: 'aws-akia',
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replacement: 'AKIA[REDACTED]',
  },
  {
    name: 'github-pat',
    re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replacement: 'github_pat_[REDACTED]',
  },
  {
    name: 'google-api',
    re: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    replacement: 'AIza[REDACTED]',
  },
  {
    name: 'stripe',
    re: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
    replacement: 'sk_[REDACTED]',
  },
  {
    name: 'slack',
    re: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
    replacement: 'xox-[REDACTED]',
  },
  {
    name: 'env-secret',
    re: /^[ \t]*(?:export[ \t]+)?([A-Z_]*(?:API[_-]?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY))[ \t]*=[ \t]*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s'"\r\n]+)[ \t]*\r?$/gim,
    replacement: '$1=[REDACTED]',
  },
  {
    name: 'env-secret-inline',
    re: /\b([A-Z_]*(?:api[_-]?key|secret|token|password|passwd))=(?:"[^"\r\n]*"|'[^'\r\n]*'|(?!\[REDACTED\])[^\s'"\r\n]+)/gi,
    replacement: '$1=[REDACTED]',
  },
];

export function redactPatterns(
  text: string,
  customRules: RedactionRule[] = []
): { text: string; count: number; ruleCounts?: Record<string, number> } {
  let out = text;
  let count = 0;
  const ruleCounts: Record<string, number> = {};
  for (const { re, replacement } of REDACTION_PATTERNS) {
    const matches = out.match(re);
    const found = matches === null ? 0 : matches.length;
    count += found;
    if (customRules.length > 0)
      ruleCounts[REDACTION_PATTERNS.find((item) => item.re === re)?.name ?? 'built-in'] = found;
    out = out.replace(re, replacement);
  }
  for (const rule of customRules) {
    const re = new RegExp(rule.pattern, rule.flags);
    const matches = out.match(re);
    const found = matches === null ? 0 : matches.length;
    count += found;
    ruleCounts[rule.name] = found;
    out = out.replace(re, `[REDACTED:${rule.name}]`);
  }
  return customRules.length > 0 ? { text: out, count, ruleCounts } : { text: out, count };
}
