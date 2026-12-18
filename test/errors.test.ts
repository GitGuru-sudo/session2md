import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Session2mdError,
  UsageError,
  SessionNotFoundError,
  CorruptSessionError,
  UnsupportedFormatError,
  PermissionError,
} from '../dist/errors.js';

describe('error classes', () => {
  test('base error carries exit code and message', () => {
    const err = new Session2mdError(1, 'boom');
    assert.strictEqual(err.exitCode, 1);
    assert.strictEqual(err.message, 'boom');
    assert.ok(err instanceof Error);
  });

  test('usage error exit code 2', () => {
    const err = new UsageError('bad usage');
    assert.strictEqual(err.exitCode, 2);
  });

  test('not found error exit code 3', () => {
    const err = new SessionNotFoundError('nope');
    assert.strictEqual(err.exitCode, 3);
    assert.ok(err instanceof Session2mdError);
  });

  test('corrupt session error exit code 4', () => {
    const err = new CorruptSessionError('bad');
    assert.strictEqual(err.exitCode, 4);
  });

  test('unsupported format error exit code 4', () => {
    const err = new UnsupportedFormatError('nope');
    assert.strictEqual(err.exitCode, 4);
  });

  test('permission error exit code 5', () => {
    const err = new PermissionError('denied');
    assert.strictEqual(err.exitCode, 5);
  });
});
