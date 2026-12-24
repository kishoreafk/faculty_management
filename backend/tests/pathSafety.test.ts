import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import {
  PathContainmentError,
  parseTimetableYear,
  resolveContainedPath,
} from '../src/utils/pathSafety.js';

describe('pathSafety', () => {
  describe('resolveContainedPath', () => {
    const baseDir = path.resolve('/tmp/storage-root/timetables');

    it('resolves valid nested paths inside baseDir', () => {
      const target = resolveContainedPath(baseDir, '42', '2026', 'abc_v1.pdf');
      assert.equal(target, path.join(baseDir, '42', '2026', 'abc_v1.pdf'));
    });

    it('rejects parent directory traversal segments', () => {
      assert.throws(
        () => resolveContainedPath(baseDir, '42', '../../../escaped-canary-dir', 'canary.txt'),
        PathContainmentError
      );
      assert.throws(
        () => resolveContainedPath(baseDir, '..', 'other-dir'),
        PathContainmentError
      );
    });

    it('rejects sibling directory prefix bypasses', () => {
      assert.throws(
        () => resolveContainedPath(baseDir, '..', 'timetables-evil', 'file.pdf'),
        PathContainmentError
      );
    });

    it('rejects absolute path segments that override baseDir', () => {
      assert.throws(
        () => resolveContainedPath(baseDir, '/etc/passwd'),
        PathContainmentError
      );
    });

    it('rejects resolving to baseDir itself', () => {
      assert.throws(
        () => resolveContainedPath(baseDir, '.'),
        PathContainmentError
      );
      assert.throws(
        () => resolveContainedPath(baseDir, 'sub', '..'),
        PathContainmentError
      );
    });

    it('rejects segments containing null bytes', () => {
      assert.throws(
        () => resolveContainedPath(baseDir, '42', '2026\0evil'),
        PathContainmentError
      );
    });
  });

  describe('parseTimetableYear', () => {
    const fixedDate = new Date('2026-06-15T00:00:00Z');

    it('defaults to current year storage dir and null DB year when omitted or empty', () => {
      for (const value of [undefined, null, '', '   ', '\t\n']) {
        const result = parseTimetableYear(value, fixedDate);
        assert.deepEqual(result, {
          valid: true,
          year: null,
          storageYear: '2026',
        });
      }
    });

    it('accepts strict four-digit integer years in [2000, 2100]', () => {
      assert.deepEqual(parseTimetableYear('2000', fixedDate), {
        valid: true,
        year: 2000,
        storageYear: '2000',
      });
      assert.deepEqual(parseTimetableYear('2026', fixedDate), {
        valid: true,
        year: 2026,
        storageYear: '2026',
      });
      assert.deepEqual(parseTimetableYear(' 2100 ', fixedDate), {
        valid: true,
        year: 2100,
        storageYear: '2100',
      });
      assert.deepEqual(parseTimetableYear(2025, fixedDate), {
        valid: true,
        year: 2025,
        storageYear: '2025',
      });
    });

    it('rejects traversal strings, out-of-range years, non-integers, and arrays', () => {
      const invalidInputs: unknown[] = [
        '../../../escaped-canary-dir',
        '../2026',
        '2026/..',
        '1999',
        '2101',
        '202',
        '20260',
        '2026a',
        'abcd',
        '2026.5',
        1999,
        2101,
        2026.5,
        NaN,
        ['2026', '../evil'],
        { year: '2026' },
        true,
      ];

      for (const invalid of invalidInputs) {
        const result = parseTimetableYear(invalid, fixedDate);
        assert.equal(result.valid, false, `Expected ${JSON.stringify(invalid)} to be rejected`);
      }
    });
  });
});
