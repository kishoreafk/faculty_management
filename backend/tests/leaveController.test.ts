import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { pool } from '../src/config/database.js';
import {
  applyLeave,
  getLeaveApplications,
  getLeaveBalance,
  getLeaveDetails,
  getPendingLeaves
} from '../src/controllers/leaveController.js';

interface RecordedQuery {
  sql: string;
  params?: any[];
}

function createMockResponse() {
  let statusCode = 200;
  let body: any = undefined;
  const res: any = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: any) {
      body = payload;
      return res;
    }
  };
  return {
    res,
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    }
  };
}

function makeLeaveRow(id: number, status: 'PENDING' | 'APPROVED' | 'REJECTED' = 'PENDING') {
  return {
    id,
    faculty_id: 10,
    leave_type_id: 1,
    start_date: '2026-01-10',
    end_date: '2026-01-11',
    total_days: 2,
    reason: `Leave reason ${id}`,
    status,
    leave_type: 'Casual Leave',
    leave_code: 'CL',
    faculty_name: 'Dr. Jane Doe',
    department: 'CSE',
    designation: 'Professor',
    employee_id: 'EMP001',
    faculty_category: 'Teaching',
    reviewer_name: status === 'PENDING' ? null : 'Admin User'
  };
}

function makeAdjustmentRow(
  id: number,
  leaveApplicationId: number,
  date: string,
  period: string,
  includeAlternateDepartment: boolean
) {
  const base: Record<string, any> = {
    id,
    leave_application_id: leaveApplicationId,
    adjustment_date: date,
    period,
    subject_code: 'CS101',
    class_section: 'A',
    room_no: '101',
    alternate_faculty_id: 20,
    confirmation_status: 'PENDING',
    remarks: 'Covered',
    alternate_faculty_name: 'Dr. Alan Turing',
    alternate_designation: 'Associate Professor',
    alternate_email: 'alan@university.edu'
  };
  if (includeAlternateDepartment) {
    base.alternate_department = 'CSE';
  }
  return base;
}

describe('leaveController batched queries and status filtering', () => {
  const originalPoolExecute = pool.execute.bind(pool);
  const originalPoolGetConnection = pool.getConnection.bind(pool);

  beforeEach(() => {
    (pool as any).execute = originalPoolExecute;
    (pool as any).getConnection = originalPoolGetConnection;
  });

  afterEach(() => {
    (pool as any).execute = originalPoolExecute;
    (pool as any).getConnection = originalPoolGetConnection;
  });

  describe('getPendingLeaves', () => {
    for (const count of [1, 10, 100]) {
      it(`runs at most 2 queries for ${count} leave row(s) and preserves adjustment fields/order`, async () => {
        const queries: RecordedQuery[] = [];
        const leaveRows = Array.from({ length: count }, (_, idx) =>
          makeLeaveRow(idx + 1, idx % 3 === 0 ? 'PENDING' : idx % 3 === 1 ? 'APPROVED' : 'REJECTED')
        );
        const adjustmentRows = [
          makeAdjustmentRow(1001, 1, '2026-01-10', 'Period 1', true),
          makeAdjustmentRow(1002, 1, '2026-01-10', 'Period 3', true),
          ...(count >= 10 ? [makeAdjustmentRow(1003, 10, '2026-01-11', 'Period 2', true)] : [])
        ];

        (pool as any).execute = async (sql: string, params?: any[]) => {
          queries.push({ sql, params });
          if (sql.includes('FROM leave_applications')) {
            return [leaveRows.map((r) => ({ ...r }))];
          }
          if (sql.includes('FROM leave_adjustments')) {
            return [adjustmentRows.map((a) => ({ ...a }))];
          }
          throw new Error(`Unexpected query: ${sql}`);
        };

        const mockRes = createMockResponse();
        await getPendingLeaves({ query: {}, user: { id: 1, role: 'ADMIN' } } as any, mockRes.res);

        assert.equal(mockRes.statusCode, 200);
        assert.equal(queries.length, 2);
        assert.deepEqual(queries[0].params, ['PENDING', 'APPROVED', 'REJECTED']);
        assert.match(queries[0].sql, /ORDER BY FIELD\(la\.status, 'PENDING', 'APPROVED', 'REJECTED'\), la\.created_at DESC/);

        assert.match(queries[1].sql, /WHERE ladj\.leave_application_id IN \(/);
        assert.match(queries[1].sql, /f\.department as alternate_department/);
        assert.match(queries[1].sql, /ORDER BY ladj\.adjustment_date, ladj\.period/);
        assert.equal(queries[1].params?.length, count);

        assert.equal(mockRes.body.length, count);
        assert.deepEqual(mockRes.body[0].adjustments, [
          makeAdjustmentRow(1001, 1, '2026-01-10', 'Period 1', true),
          makeAdjustmentRow(1002, 1, '2026-01-10', 'Period 3', true)
        ]);
        if (count > 1) {
          assert.deepEqual(mockRes.body[1].adjustments, []);
        }
        if (count >= 10) {
          assert.deepEqual(mockRes.body[9].adjustments, [
            makeAdjustmentRow(1003, 10, '2026-01-11', 'Period 2', true)
          ]);
        }
      });
    }

    it('skips adjustment query when parent query returns zero rows', async () => {
      const queries: RecordedQuery[] = [];
      (pool as any).execute = async (sql: string, params?: any[]) => {
        queries.push({ sql, params });
        return [[]];
      };

      const mockRes = createMockResponse();
      await getPendingLeaves({ query: { status: 'PENDING' } } as any, mockRes.res);

      assert.equal(mockRes.statusCode, 200);
      assert.deepEqual(mockRes.body, []);
      assert.equal(queries.length, 1);
      assert.deepEqual(queries[0].params, ['PENDING']);
    });

    it('filters by comma-separated status values (APPROVED,REJECTED)', async () => {
      const queries: RecordedQuery[] = [];
      (pool as any).execute = async (sql: string, params?: any[]) => {
        queries.push({ sql, params });
        if (sql.includes('FROM leave_applications')) {
          return [[makeLeaveRow(5, 'APPROVED'), makeLeaveRow(6, 'REJECTED')]];
        }
        return [[]];
      };

      const mockRes = createMockResponse();
      await getPendingLeaves({ query: { status: 'APPROVED,REJECTED' } } as any, mockRes.res);

      assert.equal(mockRes.statusCode, 200);
      assert.equal(queries.length, 2);
      assert.deepEqual(queries[0].params, ['APPROVED', 'REJECTED']);
      assert.match(queries[0].sql, /WHERE la\.status IN \(\?, \?\)/);
      assert.equal(mockRes.body.length, 2);
      assert.deepEqual(mockRes.body[0].adjustments, []);
      assert.deepEqual(mockRes.body[1].adjustments, []);
    });

    it('normalizes whitespace, casing, and duplicates in status filter', async () => {
      const queries: RecordedQuery[] = [];
      (pool as any).execute = async (sql: string, params?: any[]) => {
        queries.push({ sql, params });
        return [[]];
      };

      const mockRes = createMockResponse();
      await getPendingLeaves({ query: { status: ' pending , APPROVED , pending ' } } as any, mockRes.res);

      assert.equal(mockRes.statusCode, 200);
      assert.equal(queries.length, 1);
      assert.deepEqual(queries[0].params, ['PENDING', 'APPROVED']);
    });

    for (const invalidStatus of ['INVALID', 'PENDING,DELETED', 'CANCELLED', '', ' , ']) {
      it(`rejects invalid status query "${invalidStatus}" with HTTP 400 and 0 DB queries`, async () => {
        const queries: RecordedQuery[] = [];
        (pool as any).execute = async (sql: string, params?: any[]) => {
          queries.push({ sql, params });
          return [[]];
        };

        const mockRes = createMockResponse();
        await getPendingLeaves({ query: { status: invalidStatus } } as any, mockRes.res);

        assert.equal(mockRes.statusCode, 400);
        assert.equal(typeof mockRes.body.error, 'string');
        assert.equal(queries.length, 0);
      });
    }

    it('chunks adjustment lookups into batches of 500 IDs for large result sets', async () => {
      const queries: RecordedQuery[] = [];
      const leaveRows = Array.from({ length: 505 }, (_, idx) => makeLeaveRow(idx + 1, 'APPROVED'));

      (pool as any).execute = async (sql: string, params?: any[]) => {
        queries.push({ sql, params });
        if (sql.includes('FROM leave_applications')) {
          return [leaveRows.map((r) => ({ ...r }))];
        }
        if (sql.includes('FROM leave_adjustments')) {
          const ids = params as number[];
          if (ids.includes(505)) {
            return [[makeAdjustmentRow(9001, 505, '2026-01-12', 'Period 4', true)]];
          }
          return [[]];
        }
        throw new Error(`Unexpected query: ${sql}`);
      };

      const mockRes = createMockResponse();
      await getPendingLeaves({ query: { status: 'APPROVED' } } as any, mockRes.res);

      assert.equal(mockRes.statusCode, 200);
      assert.equal(queries.length, 3); // 1 parent + 2 batches (500 + 5)
      assert.equal(queries[1].params?.length, 500);
      assert.equal(queries[2].params?.length, 5);
      assert.equal(mockRes.body[504].adjustments.length, 1);
      assert.equal(mockRes.body[504].adjustments[0].id, 9001);
      assert.deepEqual(mockRes.body[0].adjustments, []);
    });
  });

  describe('getLeaveApplications', () => {
    for (const count of [1, 10, 100]) {
      it(`runs at most 2 queries for ${count} leave row(s) and preserves exact fields`, async () => {
        const queries: RecordedQuery[] = [];
        const leaveRows = Array.from({ length: count }, (_, idx) => makeLeaveRow(idx + 1, 'PENDING'));
        const adjustmentRows = [
          makeAdjustmentRow(2001, 1, '2026-02-01', 'Period 1', false),
          makeAdjustmentRow(2002, 1, '2026-02-01', 'Period 2', false)
        ];

        (pool as any).execute = async (sql: string, params?: any[]) => {
          queries.push({ sql, params });
          if (sql.includes('FROM leave_applications')) {
            return [leaveRows.map((r) => ({ ...r }))];
          }
          if (sql.includes('FROM leave_adjustments')) {
            return [adjustmentRows.map((a) => ({ ...a }))];
          }
          throw new Error(`Unexpected query: ${sql}`);
        };

        const mockRes = createMockResponse();
        await getLeaveApplications({ user: { id: 10, role: 'FACULTY' } } as any, mockRes.res);

        assert.equal(mockRes.statusCode, 200);
        assert.equal(queries.length, 2);
        assert.deepEqual(queries[0].params, [10]);
        assert.match(queries[1].sql, /WHERE ladj\.leave_application_id IN \(/);
        assert.doesNotMatch(queries[1].sql, /alternate_department/);
        assert.match(queries[1].sql, /ORDER BY ladj\.adjustment_date, ladj\.period/);
        assert.equal(queries[1].params?.length, count);

        assert.equal(mockRes.body.length, count);
        assert.deepEqual(mockRes.body[0].adjustments, adjustmentRows);
        assert.equal('alternate_department' in mockRes.body[0].adjustments[0], false);
        if (count > 1) {
          assert.deepEqual(mockRes.body[1].adjustments, []);
        }
      });
    }

    it('skips adjustment query when faculty has zero leave applications', async () => {
      const queries: RecordedQuery[] = [];
      (pool as any).execute = async (sql: string, params?: any[]) => {
        queries.push({ sql, params });
        return [[]];
      };

      const mockRes = createMockResponse();
      await getLeaveApplications({ user: { id: 42, role: 'FACULTY' } } as any, mockRes.res);

      assert.equal(mockRes.statusCode, 200);
      assert.deepEqual(mockRes.body, []);
      assert.equal(queries.length, 1);
    });
  });

  describe('applyLeave', () => {
    it('batches multiple adjustment inserts into a single INSERT statement', async () => {
      const queries: RecordedQuery[] = [];
      let begun = false;
      let committed = false;
      let rolledBack = false;
      let released = false;

      const mockConnection = {
        beginTransaction: async () => {
          begun = true;
        },
        commit: async () => {
          committed = true;
        },
        rollback: async () => {
          rolledBack = true;
        },
        release: () => {
          released = true;
        },
        execute: async (sql: string, params?: any[]) => {
          queries.push({ sql, params });
          if (sql.includes('SELECT @leave_id as leave_id')) {
            return [[{ leave_id: 77, result: 'SUCCESS' }]];
          }
          return [[]];
        }
      };

      (pool as any).getConnection = async () => mockConnection;

      const adjustments = [
        {
          date: '2026-03-01',
          period: 'Period 1',
          subject: 'CS101',
          class_section: 'A',
          room_no: '101',
          alternate_faculty_id: 21,
          remarks: 'First class'
        },
        {
          date: '2026-03-01',
          period: 'Period 3',
          subject: 'CS102',
          class_section: 'B',
          room_no: '102',
          alternate_faculty_id: 22,
          remarks: 'Second class'
        },
        {
          date: '2026-03-02',
          period: 'Period 2',
          subject: 'CS103',
          class_section: 'C',
          room_no: '103',
          alternate_faculty_id: 23,
          remarks: 'Third class'
        }
      ];

      const mockRes = createMockResponse();
      await applyLeave(
        {
          user: { id: 10, role: 'FACULTY' },
          body: {
            leave_type_id: 1,
            start_date: '2026-03-01',
            end_date: '2026-03-02',
            total_days: 2,
            reason: 'Conference',
            adjustments
          }
        } as any,
        mockRes.res
      );

      assert.equal(mockRes.statusCode, 200);
      assert.deepEqual(mockRes.body, {
        message: 'Leave application submitted successfully',
        leave_id: 77
      });
      assert.equal(begun, true);
      assert.equal(committed, true);
      assert.equal(rolledBack, false);
      assert.equal(released, true);

      const insertQueries = queries.filter((q) => q.sql.includes('INSERT INTO leave_adjustments'));
      assert.equal(insertQueries.length, 1);
      assert.equal(insertQueries[0].params?.length, 24);
      assert.deepEqual(insertQueries[0].params, [
        77, '2026-03-01', 'Period 1', 'CS101', 'A', '101', 21, 'First class',
        77, '2026-03-01', 'Period 3', 'CS102', 'B', '102', 22, 'Second class',
        77, '2026-03-02', 'Period 2', 'CS103', 'C', '103', 23, 'Third class'
      ]);
    });

    it('skips adjustment insert when adjustments array is empty', async () => {
      const queries: RecordedQuery[] = [];
      let committed = false;
      let released = false;

      (pool as any).getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {
          committed = true;
        },
        rollback: async () => {},
        release: () => {
          released = true;
        },
        execute: async (sql: string, params?: any[]) => {
          queries.push({ sql, params });
          if (sql.includes('SELECT @leave_id as leave_id')) {
            return [[{ leave_id: 88, result: 'SUCCESS' }]];
          }
          return [[]];
        }
      });

      const mockRes = createMockResponse();
      await applyLeave(
        {
          user: { id: 10, role: 'FACULTY' },
          body: {
            leave_type_id: 1,
            start_date: '2026-03-05',
            end_date: '2026-03-05',
            total_days: 1,
            reason: 'Personal',
            adjustments: []
          }
        } as any,
        mockRes.res
      );

      assert.equal(mockRes.statusCode, 200);
      assert.equal(committed, true);
      assert.equal(released, true);
      const insertQueries = queries.filter((q) => q.sql.includes('INSERT INTO leave_adjustments'));
      assert.equal(insertQueries.length, 0);
    });

    it('rolls back without inserting adjustments when sp_apply_leave fails', async () => {
      const queries: RecordedQuery[] = [];
      let rolledBack = false;
      let committed = false;
      let released = false;

      (pool as any).getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {
          committed = true;
        },
        rollback: async () => {
          rolledBack = true;
        },
        release: () => {
          released = true;
        },
        execute: async (sql: string, params?: any[]) => {
          queries.push({ sql, params });
          if (sql.includes('SELECT @leave_id as leave_id')) {
            return [[{ leave_id: null, result: 'INSUFFICIENT_BALANCE' }]];
          }
          return [[]];
        }
      });

      const mockRes = createMockResponse();
      await applyLeave(
        {
          user: { id: 10, role: 'FACULTY' },
          body: {
            leave_type_id: 1,
            start_date: '2026-03-05',
            end_date: '2026-03-15',
            total_days: 11,
            reason: 'Vacation',
            adjustments: [
              {
                date: '2026-03-05',
                period: 'Period 1',
                subject: 'CS101',
                class_section: 'A',
                room_no: '101',
                alternate_faculty_id: 21,
                remarks: ''
              }
            ]
          }
        } as any,
        mockRes.res
      );

      assert.equal(mockRes.statusCode, 400);
      assert.deepEqual(mockRes.body, { error: 'Insufficient leave balance' });
      assert.equal(rolledBack, true);
      assert.equal(committed, false);
      assert.equal(released, true);
      const insertQueries = queries.filter((q) => q.sql.includes('INSERT INTO leave_adjustments'));
      assert.equal(insertQueries.length, 0);
    });

    for (const testCase of [
      {
        name: 'negative total_days (-5)',
        body: {
          leave_type_id: 1,
          start_date: '2026-07-01',
          end_date: '2026-07-05',
          total_days: -5,
          reason: 'Negative days attack',
          leave_category: 'FULL_DAY'
        }
      },
      {
        name: 'zero total_days (0)',
        body: {
          leave_type_id: 1,
          start_date: '2026-07-01',
          end_date: '2026-07-01',
          total_days: 0,
          reason: 'Zero days attack',
          leave_category: 'FULL_DAY'
        }
      },
      {
        name: 'inverted date range (end_date < start_date)',
        body: {
          leave_type_id: 1,
          start_date: '2026-07-05',
          end_date: '2026-07-01',
          reason: 'Inverted dates',
          leave_category: 'FULL_DAY'
        }
      },
      {
        name: 'mismatched client total_days for FULL_DAY',
        body: {
          leave_type_id: 1,
          start_date: '2026-07-01',
          end_date: '2026-07-05',
          total_days: 1,
          reason: 'Under-reported days',
          leave_category: 'FULL_DAY'
        }
      },
      {
        name: 'invalid calendar date (2026-02-30)',
        body: {
          leave_type_id: 1,
          start_date: '2026-02-30',
          end_date: '2026-03-01',
          reason: 'Rollover date',
          leave_category: 'FULL_DAY'
        }
      },
      {
        name: 'non-ISO date string',
        body: {
          leave_type_id: 1,
          start_date: 'not-a-date',
          end_date: '2026-07-05',
          reason: 'Malformed date',
          leave_category: 'FULL_DAY'
        }
      },
      {
        name: 'multi-day HALF_DAY request',
        body: {
          leave_type_id: 1,
          start_date: '2026-07-01',
          end_date: '2026-07-02',
          reason: 'Invalid half day span',
          leave_category: 'HALF_DAY'
        }
      },
      {
        name: 'invalid leave_category',
        body: {
          leave_type_id: 1,
          start_date: '2026-07-01',
          end_date: '2026-07-01',
          reason: 'Unknown category',
          leave_category: 'WEEKLY'
        }
      },
      {
        name: 'HOURLY request missing hours',
        body: {
          leave_type_id: 1,
          start_date: '2026-07-01',
          end_date: '2026-07-01',
          reason: 'Missing hours',
          leave_category: 'HOURLY'
        }
      },
      {
        name: 'HOURLY request with negative hours',
        body: {
          leave_type_id: 1,
          start_date: '2026-07-01',
          end_date: '2026-07-01',
          hours: -2,
          reason: 'Negative hours',
          leave_category: 'HOURLY'
        }
      },
      {
        name: 'HOURLY request exceeding 8 hours',
        body: {
          leave_type_id: 1,
          start_date: '2026-07-01',
          end_date: '2026-07-01',
          hours: 9,
          reason: 'Too many hours',
          leave_category: 'HOURLY'
        }
      },
      {
        name: 'multi-day HOURLY request',
        body: {
          leave_type_id: 1,
          start_date: '2026-07-01',
          end_date: '2026-07-02',
          hours: 2,
          reason: 'Multi-day hourly',
          leave_category: 'HOURLY'
        }
      }
    ]) {
      it(`rejects ${testCase.name} with HTTP 400 and acquires 0 DB connections`, async () => {
        let connectionRequested = false;
        (pool as any).getConnection = async () => {
          connectionRequested = true;
          throw new Error('getConnection should not be called on invalid input');
        };

        const mockRes = createMockResponse();
        await applyLeave(
          {
            user: { id: 10, role: 'FACULTY' },
            body: testCase.body
          } as any,
          mockRes.res
        );

        assert.equal(mockRes.statusCode, 400);
        assert.equal(typeof mockRes.body?.error, 'string');
        assert.equal(connectionRequested, false);
      });
    }

    it('computes FULL_DAY total_days on the server when client omits total_days', async () => {
      const queries: RecordedQuery[] = [];
      let committed = false;

      (pool as any).getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {
          committed = true;
        },
        rollback: async () => {},
        release: () => {},
        execute: async (sql: string, params?: any[]) => {
          queries.push({ sql, params });
          if (sql.includes('SELECT @leave_id as leave_id')) {
            return [[{ leave_id: 91, result: 'SUCCESS' }]];
          }
          return [[]];
        }
      });

      const mockRes = createMockResponse();
      await applyLeave(
        {
          user: { id: 10, role: 'FACULTY' },
          body: {
            leave_type_id: 1,
            start_date: '2026-07-01',
            end_date: '2026-07-05',
            reason: 'Family function',
            leave_category: 'FULL_DAY'
          }
        } as any,
        mockRes.res
      );

      assert.equal(mockRes.statusCode, 200);
      assert.equal(committed, true);
      assert.equal(queries[0].params?.[4], 5);
      assert.equal(queries[0].params?.[6], 'FULL_DAY');
    });

    it('computes HALF_DAY as 0.5 days on the server for a single-day request', async () => {
      const queries: RecordedQuery[] = [];
      let committed = false;

      (pool as any).getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {
          committed = true;
        },
        rollback: async () => {},
        release: () => {},
        execute: async (sql: string, params?: any[]) => {
          queries.push({ sql, params });
          if (sql.includes('SELECT @leave_id as leave_id')) {
            return [[{ leave_id: 92, result: 'SUCCESS' }]];
          }
          return [[]];
        }
      });

      const mockRes = createMockResponse();
      await applyLeave(
        {
          user: { id: 10, role: 'FACULTY' },
          body: {
            leave_type_id: 1,
            start_date: '2026-07-01',
            end_date: '2026-07-01',
            reason: 'Doctor appointment',
            leave_category: 'HALF_DAY'
          }
        } as any,
        mockRes.res
      );

      assert.equal(mockRes.statusCode, 200);
      assert.equal(committed, true);
      assert.equal(queries[0].params?.[4], 0.5);
      assert.equal(queries[0].params?.[6], 'HALF_DAY');
    });

    it('computes HOURLY fractional days on the server from explicit positive hours', async () => {
      const queries: RecordedQuery[] = [];
      let committed = false;

      (pool as any).getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {
          committed = true;
        },
        rollback: async () => {},
        release: () => {},
        execute: async (sql: string, params?: any[]) => {
          queries.push({ sql, params });
          if (sql.includes('SELECT @leave_id as leave_id')) {
            return [[{ leave_id: 93, result: 'SUCCESS' }]];
          }
          return [[]];
        }
      });

      const mockRes = createMockResponse();
      await applyLeave(
        {
          user: { id: 10, role: 'FACULTY' },
          body: {
            leave_type_id: 1,
            start_date: '2026-07-01',
            end_date: '2026-07-01',
            hours: 2,
            reason: 'Short errand',
            leave_category: 'HOURLY'
          }
        } as any,
        mockRes.res
      );

      assert.equal(mockRes.statusCode, 200);
      assert.equal(committed, true);
      assert.equal(queries[0].params?.[4], 0.25);
      assert.equal(queries[0].params?.[6], 'HOURLY');
    });

    it('maps INVALID_DAYS from sp_apply_leave to HTTP 400 and rolls back', async () => {
      let rolledBack = false;
      let committed = false;
      let released = false;

      (pool as any).getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {
          committed = true;
        },
        rollback: async () => {
          rolledBack = true;
        },
        release: () => {
          released = true;
        },
        execute: async (sql: string) => {
          if (sql.includes('SELECT @leave_id as leave_id')) {
            return [[{ leave_id: null, result: 'INVALID_DAYS' }]];
          }
          return [[]];
        }
      });

      const mockRes = createMockResponse();
      await applyLeave(
        {
          user: { id: 10, role: 'FACULTY' },
          body: {
            leave_type_id: 1,
            start_date: '2026-07-01',
            end_date: '2026-07-02',
            reason: 'Defensive DB rejection test'
          }
        } as any,
        mockRes.res
      );

      assert.equal(mockRes.statusCode, 400);
      assert.deepEqual(mockRes.body, {
        error: 'Invalid leave dates or total days must be greater than zero'
      });
      assert.equal(rolledBack, true);
      assert.equal(committed, false);
      assert.equal(released, true);
    });

    it('POST /api/leave/apply rejects total_days: -5 with HTTP 400 and keeps balance reserved unchanged', async () => {
      let reserved = 0;
      const balance = 2;

      (pool as any).execute = async (sql: string) => {
        if (sql.includes('FROM leave_balances')) {
          return [[{ leave_type_id: 1, balance, reserved, available: balance - reserved }]];
        }
        throw new Error(`Unexpected pool.execute: ${sql}`);
      };

      (pool as any).getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        execute: async (sql: string, params?: any[]) => {
          if (sql.includes('CALL sp_apply_leave')) {
            const totalDays = params?.[4];
            if (totalDays > 0 && balance - reserved >= totalDays) {
              reserved += totalDays;
            }
          }
          if (sql.includes('SELECT @leave_id as leave_id')) {
            return [[{ leave_id: null, result: 'INSUFFICIENT_BALANCE' }]];
          }
          return [[]];
        }
      });

      const app = express();
      app.use(express.json());
      app.use((req: any, _res, next) => {
        req.user = { id: 10, role: 'FACULTY' };
        next();
      });
      app.post('/api/leave/apply', applyLeave as any);
      app.get('/api/leave/balance', getLeaveBalance as any);

      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${port}`;

      try {
        const negRes = await fetch(`${baseUrl}/api/leave/apply`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            leave_type_id: 1,
            start_date: '2026-07-01',
            end_date: '2026-07-05',
            total_days: -5,
            reason: 'Verification test: negative total_days',
            leave_category: 'FULL_DAY'
          })
        });

        assert.equal(negRes.status, 400);

        const balRes = await fetch(`${baseUrl}/api/leave/balance`);
        assert.equal(balRes.status, 200);
        const balances = (await balRes.json()) as any[];
        assert.equal(balances[0].reserved, 0);
        assert.equal(balances[0].available, 2);
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve()))
        );
      }
    });
  });

  describe('getLeaveDetails authorization and validation', () => {
    it('returns HTTP 200 with adjustments for the owning FACULTY user', async () => {
      const queries: RecordedQuery[] = [];
      const leave = { ...makeLeaveRow(1, 'PENDING'), faculty_id: 101, reason: 'CANARY_LEAVE_REASON_USER_A' };
      const adjustments = [makeAdjustmentRow(3001, 1, '2026-01-10', 'Period 1', true)];

      (pool as any).execute = async (sql: string, params?: any[]) => {
        queries.push({ sql, params });
        if (sql.includes('FROM leave_applications')) {
          return [[{ ...leave }]];
        }
        if (sql.includes('FROM leave_adjustments')) {
          return [adjustments.map((a) => ({ ...a }))];
        }
        throw new Error(`Unexpected query: ${sql}`);
      };

      const mockRes = createMockResponse();
      await getLeaveDetails(
        { params: { id: '1' }, user: { id: 101, email: 'usera@test.edu', role: 'FACULTY' } } as any,
        mockRes.res
      );

      assert.equal(mockRes.statusCode, 200);
      assert.equal(queries.length, 2);
      assert.deepEqual(queries[0].params, [1]);
      assert.deepEqual(queries[1].params, [1]);
      assert.equal(mockRes.body.reason, 'CANARY_LEAVE_REASON_USER_A');
      assert.deepEqual(mockRes.body.adjustments, adjustments);
    });

    for (const role of ['ADMIN', 'SUPER_ADMIN', 'HOD']) {
      it(`returns HTTP 200 with adjustments for ${role} reviewer`, async () => {
        const queries: RecordedQuery[] = [];
        const leave = { ...makeLeaveRow(1, 'PENDING'), faculty_id: 101, reason: 'CANARY_LEAVE_REASON_USER_A' };
        const adjustments = [makeAdjustmentRow(3002, 1, '2026-01-10', 'Period 2', true)];

        (pool as any).execute = async (sql: string, params?: any[]) => {
          queries.push({ sql, params });
          if (sql.includes('FROM leave_applications')) {
            return [[{ ...leave }]];
          }
          if (sql.includes('FROM leave_adjustments')) {
            return [adjustments.map((a) => ({ ...a }))];
          }
          throw new Error(`Unexpected query: ${sql}`);
        };

        const mockRes = createMockResponse();
        await getLeaveDetails(
          { params: { id: '1' }, user: { id: 999, email: `${role.toLowerCase()}@test.edu`, role } } as any,
          mockRes.res
        );

        assert.equal(mockRes.statusCode, 200);
        assert.equal(queries.length, 2);
        assert.equal(mockRes.body.reason, 'CANARY_LEAVE_REASON_USER_A');
        assert.deepEqual(mockRes.body.adjustments, adjustments);
      });
    }

    it('returns HTTP 403 without querying leave_adjustments for another FACULTY user', async () => {
      const queries: RecordedQuery[] = [];
      const leave = { ...makeLeaveRow(1, 'PENDING'), faculty_id: 101, reason: 'CANARY_LEAVE_REASON_USER_A' };

      (pool as any).execute = async (sql: string, params?: any[]) => {
        queries.push({ sql, params });
        if (sql.includes('FROM leave_applications')) {
          return [[{ ...leave }]];
        }
        throw new Error(`Secondary query should not run for unauthorized user: ${sql}`);
      };

      const mockRes = createMockResponse();
      await getLeaveDetails(
        { params: { id: '1' }, user: { id: 202, email: 'userb@test.edu', role: 'FACULTY' } } as any,
        mockRes.res
      );

      assert.equal(mockRes.statusCode, 403);
      assert.deepEqual(mockRes.body, { error: 'Unauthorized' });
      assert.equal(queries.length, 1);
      assert.equal(JSON.stringify(mockRes.body).includes('CANARY_LEAVE_REASON_USER_A'), false);
    });

    it('returns HTTP 404 when leave application does not exist', async () => {
      const queries: RecordedQuery[] = [];
      (pool as any).execute = async (sql: string, params?: any[]) => {
        queries.push({ sql, params });
        return [[]];
      };

      const mockRes = createMockResponse();
      await getLeaveDetails(
        { params: { id: '9999' }, user: { id: 202, email: 'userb@test.edu', role: 'FACULTY' } } as any,
        mockRes.res
      );

      assert.equal(mockRes.statusCode, 404);
      assert.deepEqual(mockRes.body, { error: 'Leave application not found' });
      assert.equal(queries.length, 1);
    });

    for (const invalidId of ['abc', '0', '-1', '1.5', '1; DROP TABLE leave_applications', '']) {
      it(`rejects invalid leave ID "${invalidId}" with HTTP 400 and 0 DB queries`, async () => {
        const queries: RecordedQuery[] = [];
        (pool as any).execute = async (sql: string, params?: any[]) => {
          queries.push({ sql, params });
          return [[]];
        };

        const mockRes = createMockResponse();
        await getLeaveDetails(
          { params: { id: invalidId }, user: { id: 101, email: 'usera@test.edu', role: 'FACULTY' } } as any,
          mockRes.res
        );

        assert.equal(mockRes.statusCode, 400);
        assert.equal(typeof mockRes.body.error, 'string');
        assert.equal(queries.length, 0);
      });
    }
  });
});
