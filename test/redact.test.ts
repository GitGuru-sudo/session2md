import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { redactPatterns, REDACTION_PATTERNS } from '../dist/core/redact.js';

describe('redaction patterns', () => {
  test('every pattern is defined and non-empty', () => {
    assert.ok(REDACTION_PATTERNS.length > 0);
    for (const p of REDACTION_PATTERNS) {
      assert.ok(p.name);
      assert.ok(p.re instanceof RegExp);
      assert.ok(p.replacement);
    }
  });

  test('private keys are redacted', () => {
    const { text, count } = redactPatterns(
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEogIBAAKCAQEA\n-----END RSA PRIVATE KEY-----'
    );
    assert.ok(count > 0);
    assert.ok(!text.includes('MIIEog'));
    assert.ok(text.includes('REDACTED'));
  });

  test('jwt tokens are redacted', () => {
    const { text, count } = redactPatterns(
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0In0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'
    );
    assert.ok(count > 0);
    assert.ok(!text.includes('eyJhbGci'));
    assert.ok(text.includes('[JWT REDACTED]'));
  });

  test('bearer tokens are redacted', () => {
    const { text, count } = redactPatterns('Authorization: Bearer hf_9876543210abcdef');
    assert.ok(count > 0);
    assert.ok(!text.includes('hf_9876543210abcdef'));
    assert.ok(text.includes('Bearer [REDACTED]'));
  });

  test('openai sk- keys are redacted', () => {
    const { text, count } = redactPatterns('sk-proj-1234567890abcdef');
    assert.ok(count > 0);
    assert.ok(!text.includes('sk-proj-1234567890abcdef'));
    assert.ok(text.includes('sk-[REDACTED]'));
  });

  test('github ghp_ tokens are redacted', () => {
    const { text, count } = redactPatterns('ghp_1234567890abcdefgh');
    assert.ok(count > 0);
    assert.ok(text.includes('ghp_[REDACTED]'));
  });

  test('aws AKIA keys are redacted', () => {
    const { text, count } = redactPatterns('AKIAIOSFODNN7EXAMPLE');
    assert.ok(count > 0);
    assert.ok(text.includes('AKIA[REDACTED]'));
  });

  test('env-style secrets are redacted', () => {
    const { text } = redactPatterns('API_KEY=secret-value-123\npassword=hunter2');
    assert.ok(!text.includes('secret-value-123'));
    assert.ok(!text.includes('hunter2'));
    assert.ok(text.includes('API_KEY=[REDACTED]'));
    assert.ok(text.includes('password=[REDACTED]'));
  });

  test('inline env secrets are redacted', () => {
    const { text } = redactPatterns('token=abc123 and other stuff');
    assert.ok(!text.includes('abc123'));
  });

  test('normal text is left unchanged', () => {
    const { text, count } = redactPatterns('hello world, no secrets here');
    assert.strictEqual(count, 0);
    assert.strictEqual(text, 'hello world, no secrets here');
  });

  test('short lookalike tokens are not redacted', () => {
    const { text, count } = redactPatterns('sk-short and ghp_abc');
    assert.strictEqual(count, 0);
    assert.strictEqual(text, 'sk-short and ghp_abc');
  });
});
