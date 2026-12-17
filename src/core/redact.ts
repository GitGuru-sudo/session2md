export interface RedactionPattern {
  name: string;
  re: RegExp;
  replacement: string;
}

export const REDACTION_PATTERNS: RedactionPattern[] = [
  {
    name: "private-key",
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacement: "-----BEGIN REDACTED PRIVATE KEY-----\n[REDACTED]\n-----END REDACTED PRIVATE KEY-----",
  },
  {
    name: "jwt",
    re: /\b[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: "[JWT REDACTED]",
  },
  {
    name: "bearer",
    re: /\bBearer\s+[A-Za-z0-9\-_.+/=]{8,}/gi,
    replacement: "Bearer [REDACTED]",
  },
  {
    name: "openai-sk",
    re: /\bsk-[A-Za-z0-9\-]{16,}\b/g,
    replacement: "sk-[REDACTED]",
  },
  {
    name: "github-ghp",
    re: /\bghp_[A-Za-z0-9]{16,}\b/g,
    replacement: "ghp_[REDACTED]",
  },
  {
    name: "aws-akia",
    re: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: "AKIA[REDACTED]",
  },
  {
    name: "env-secret",
    re: /^[ \t]*(api[_-]?key|secret|token|password|passwd|private_key)[ \t]*[:=].*$/gmi,
    replacement: "$1=[REDACTED]",
  },
  {
    name: "env-secret-inline",
    re: /\b(api[_-]?key|secret|token|password|passwd)\s*[:=]\s*\S+/gi,
    replacement: "$1=[REDACTED]",
  },
];

export function redactPatterns(text: string): { text: string; count: number } {
  let out = text;
  let count = 0;
  for (const { re, replacement } of REDACTION_PATTERNS) {
    const matches = out.match(re);
    count += matches ? matches.length : 0;
    out = out.replace(re, replacement);
  }
  return { text: out, count };
}
