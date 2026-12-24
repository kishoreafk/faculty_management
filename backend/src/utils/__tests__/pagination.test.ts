import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampLimit,
  parsePagePagination,
  parseLimitOffsetPagination,
  parseStatusFilter,
  MAX_PAGE_SIZE,
  MIN_PAGE_SIZE
} from '../pagination.js';

describe('pagination utilities', () => {
  it('clamps limit to 1..100 and falls back to default for invalid input', () => {
    assert.equal(clampLimit('9999', 25), MAX_PAGE_SIZE);
    assert.equal(clampLimit(500, 25), MAX_PAGE_SIZE);
    assert.equal(clampLimit('0', 25), MIN_PAGE_SIZE);
    assert.equal(clampLimit('-10', 25), MIN_PAGE_SIZE);
    assert.equal(clampLimit('abc', 25), 25);
    assert.equal(clampLimit(undefined, 50), 50);
    assert.equal(clampLimit('25', 50), 25);
    assert.equal(clampLimit('100', 50), 100);
  });

  it('parses page and pageSize with clamping and non-negative offsets', () => {
    assert.deepEqual(parsePagePagination({ page: '1', pageSize: '9999' }, 50), {
      page: 1,
      pageSize: 100,
      limit: 100,
      offset: 0
    });

    assert.deepEqual(parsePagePagination({ page: '3', pageSize: '25' }, 50), {
      page: 3,
      pageSize: 25,
      limit: 25,
      offset: 50
    });

    assert.deepEqual(parsePagePagination({ page: '-2', pageSize: '0' }, 25), {
      page: 1,
      pageSize: 1,
      limit: 1,
      offset: 0
    });

    assert.deepEqual(parsePagePagination({ page: 'invalid', pageSize: 'bad' }, 25), {
      page: 1,
      pageSize: 25,
      limit: 25,
      offset: 0
    });
  });

  it('parses limit and offset with clamping and non-negative validation', () => {
    assert.deepEqual(parseLimitOffsetPagination({ limit: '9999', offset: '-50' }, 50), {
      limit: 100,
      offset: 0
    });

    assert.deepEqual(parseLimitOffsetPagination({ limit: '25', offset: '50' }, 50), {
      limit: 25,
      offset: 50
    });

    assert.deepEqual(parseLimitOffsetPagination({}, 50), {
      limit: 50,
      offset: 0
    });
  });

  it('validates single and comma-separated statuses against an allowlist', () => {
    const allowed = ['PENDING', 'APPROVED', 'REJECTED'] as const;
    assert.deepEqual(parseStatusFilter('PENDING', allowed), ['PENDING']);
    assert.deepEqual(parseStatusFilter('approved, rejected', allowed), ['APPROVED', 'REJECTED']);
    assert.deepEqual(parseStatusFilter('PENDING,INVALID,PENDING', allowed), ['PENDING']);
    assert.deepEqual(parseStatusFilter('DROP TABLE', allowed), []);
    assert.deepEqual(parseStatusFilter(undefined, allowed), []);
  });
});
