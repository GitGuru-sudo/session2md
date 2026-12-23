import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sinceTimestamp } from '../dist/filters.js';
import { UsageError } from '../dist/errors.js';

test('sinceTimestamp parses durations and strict UTC dates', () => {
  const now = Date.UTC(2026, 0, 15);
  assert.equal(sinceTimestamp('7d', now), now - 7 * 24 * 60 * 60 * 1000);
  assert.equal(sinceTimestamp('24h', now), now - 24 * 60 * 60 * 1000);
  assert.equal(sinceTimestamp('2w', now), now - 14 * 24 * 60 * 60 * 1000);
  assert.equal(sinceTimestamp('2026-01-01'), Date.UTC(2026, 0, 1));
});

test('sinceTimestamp rejects unsupported and impossible values with exit code 2', () => {
  for (const value of ['0d', '1m', '2026-02-30', 'yesterday']) {
    assert.throws(
      () => sinceTimestamp(value),
      (error: unknown) => {
        assert.ok(error instanceof UsageError);
        assert.equal(error.exitCode, 2);
        assert.match(error.message, /Invalid --since value/);
        return true;
      }
    );
  }
});
