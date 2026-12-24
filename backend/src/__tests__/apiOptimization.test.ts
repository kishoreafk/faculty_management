import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import jwt from 'jsonwebtoken';
import { app } from '../server.js';
import { pool } from '../config/database.js';

interface RecordedQuery {
  sql: string;
  params: any[];
}

const JWT_SECRET = 'test-jwt-secret-key';

const makeRequest = (
  port: number,
  path: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; rawBody: Buffer; json: any }> => {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: 'GET',
        headers
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          const rawBody = Buffer.concat(chunks);
          let bodyBuffer = rawBody;
          if (res.headers['content-encoding'] === 'gzip') {
            bodyBuffer = zlib.gunzipSync(rawBody);
          }
          const text = bodyBuffer.toString('utf8');
          let json: any = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = text;
          }
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            rawBody,
            json
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
};

describe('API compression, column projections, and server-side pagination', () => {
  let server: http.Server;
  let port: number;
  let adminToken: string;
  let facultyToken: string;
  const originalExecute = pool.execute.bind(pool);
  let recordedQueries: RecordedQuery[] = [];

  // Seeded in-memory tables
  const seededFaculty = Array.from({ length: 150 }, (_, i) => ({
    id: i + 1,
    employee_id: `EMP${String(i + 1).padStart(4, '0')}`,
    name: `Faculty User ${i + 1}`,
    email: `faculty${i + 1}@example.edu`,
    password_hash: `$2b$10$secretHashValueShouldNeverLeak${i + 1}`,
    role_id: i === 0 ? 2 : 4,
    faculty_type_id: 1,
    department: i % 2 === 0 ? 'CSE' : 'ECE',
    designation: 'Assistant Professor',
    doj: '2022-01-15',
    gender: 'MALE',
    experience_years: 3,
    qualification: 'PhD',
    profile_image: null,
    approved: i < 120 ? 1 : 0,
    active: 1,
    deleted: 0,
    deleted_at: null,
    created_by_admin: 1,
    force_password_reset: 0,
    last_login: '2026-01-01T10:00:00.000Z',
    created_at: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(),
    assigned_timetable_file_id: null,
    faculty_type_name: 'Assistant Professor',
    role_name: i === 0 ? 'ADMIN' : 'FACULTY',
    pending_leave_count: 1,
    pending_product_count: 1
  }));

  const seededProducts = Array.from({ length: 150 }, (_, i) => ({
    id: i + 1,
    faculty_id: (i % 10) + 1,
    item_name: `Lab Equipment Item ${i + 1}`,
    quantity: (i % 5) + 1,
    reason: `Required for semester laboratory experiments and student project work #${i + 1}`,
    status: i < 40 ? 'PENDING' : i < 100 ? 'APPROVED' : 'REJECTED',
    admin_id: i < 40 ? null : 1,
    admin_reason: i < 40 ? null : `Reviewed request #${i + 1}`,
    reviewed_at: i < 40 ? null : '2026-02-01T10:00:00.000Z',
    deleted_at: null,
    created_at: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(),
    updated_at: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(),
    faculty_name: `Faculty User ${(i % 10) + 1}`,
    department: 'CSE',
    employee_id: `EMP000${(i % 10) + 1}`,
    designation: 'Assistant Professor',
    email: `faculty${(i % 10) + 1}@example.edu`,
    admin_name: i < 40 ? null : 'Faculty User 1'
  }));

  const seededLeaves = Array.from({ length: 150 }, (_, i) => ({
    id: i + 1,
    faculty_id: (i % 10) + 1,
    leave_type_id: 1,
    form_id: null,
    start_date: '2026-03-01',
    end_date: '2026-03-03',
    total_days: 3,
    leave_category: 'FULL_DAY',
    reason: `Medical or personal leave application reason #${i + 1}`,
    is_during_exam: 0,
    contact_during_leave: '9999999999',
    remarks: `Remark #${i + 1}`,
    attachments: JSON.stringify([{ name: `doc-${i + 1}.pdf`, data: 'x'.repeat(200) }]),
    payload: JSON.stringify({ meta: 'y'.repeat(200) }),
    status: i < 35 ? 'PENDING' : i < 95 ? 'APPROVED' : 'REJECTED',
    reviewer_id: i < 35 ? null : 1,
    review_reason: i < 35 ? null : `Reviewed leave #${i + 1}`,
    reviewed_at: i < 35 ? null : '2026-02-05T10:00:00.000Z',
    deleted_at: null,
    created_at: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(),
    updated_at: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(),
    leave_type: 'Casual Leave',
    leave_code: 'CL',
    faculty_name: `Faculty User ${(i % 10) + 1}`,
    department: 'CSE',
    designation: 'Assistant Professor',
    employee_id: `EMP000${(i % 10) + 1}`,
    email: `faculty${(i % 10) + 1}@example.edu`,
    faculty_category: 'Teaching',
    reviewer_name: i < 35 ? null : 'Faculty User 1'
  }));

  const seededAdminLogs = Array.from({ length: 150 }, (_, i) => ({
    id: i + 1,
    admin_id: 1,
    action_type: i % 2 === 0 ? 'PRODUCT_APPROVE' : 'LEAVE_APPROVE',
    resource_type: i % 2 === 0 ? 'product_request' : 'leave_application',
    resource_id: i + 1,
    payload: { largeBlob: 'P'.repeat(400), index: i },
    before_state: { status: 'PENDING', snapshot: 'B'.repeat(200) },
    after_state: { status: 'APPROVED', snapshot: 'A'.repeat(200) },
    reason: `Audit log reason #${i + 1}`,
    ip_address: '127.0.0.1',
    user_agent: 'Mozilla/5.0',
    created_at: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(),
    admin_name: 'Faculty User 1',
    admin_email: 'faculty1@example.edu'
  }));

  const projectColumns = (sql: string, row: Record<string, any>): Record<string, any> => {
    const match = sql.match(/SELECT\s+([\s\S]+?)\s+FROM\s+/i);
    if (!match) return row;
    const selectClause = match[1];
    if (/\*/.test(selectClause)) {
      return { ...row };
    }
    const result: Record<string, any> = {};
    // Split on top-level commas (ignore commas inside subqueries/parens)
    const cols: string[] = [];
    let depth = 0;
    let current = '';
    for (const ch of selectClause) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) {
        cols.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) cols.push(current.trim());

    for (const col of cols) {
      const aliasMatch = col.match(/\s+as\s+(\w+)$/i);
      const literalMatch = col.match(/^'([^']+)'\s+as\s+(\w+)$/i);
      if (literalMatch) {
        result[literalMatch[2]] = literalMatch[1];
        continue;
      }
      const key = aliasMatch ? aliasMatch[1] : col.split('.').pop()!.trim();
      if (key in row) {
        result[key] = row[key];
      }
    }
    return result;
  };

  const applyLimitOffset = <T>(sql: string, rows: T[]): T[] => {
    const limitMatch = sql.match(/LIMIT\s+(\d+)/i);
    const offsetMatch = sql.match(/OFFSET\s+(\d+)/i);
    const offset = offsetMatch ? Number(offsetMatch[1]) : 0;
    const limit = limitMatch ? Number(limitMatch[1]) : rows.length;
    return rows.slice(offset, offset + limit);
  };

  before(async () => {
    process.env.JWT_SECRET = JWT_SECRET;
    adminToken = jwt.sign({ id: 1, email: 'faculty1@example.edu', role: 'ADMIN', tokenVersion: 1 }, JWT_SECRET);
    facultyToken = jwt.sign({ id: 2, email: 'faculty2@example.edu', role: 'FACULTY', tokenVersion: 1 }, JWT_SECRET);

    (pool as any).execute = async (sql: string, params: any[] = []) => {
      recordedQueries.push({ sql, params });
      const normalized = sql.replace(/\s+/g, ' ').trim();

      // Auth lookup
      if (normalized.includes('FROM faculty f JOIN roles r ON f.role_id = r.id WHERE f.id = ?')) {
        const user = seededFaculty.find((f) => f.id === Number(params[0]));
        return [
          user
            ? [
                {
                  id: user.id,
                  email: user.email,
                  active: user.active,
                  deleted: user.deleted,
                  approved: user.approved,
                  token_version: 1,
                  role_name: user.role_name
                }
              ]
            : [],
          []
        ];
      }

      // Grouped status counts for product_requests
      if (normalized.includes('FROM product_requests pr') && normalized.includes('GROUP BY pr.status')) {
        const counts = ['PENDING', 'APPROVED', 'REJECTED'].map((status) => ({
          status,
          count: seededProducts.filter((p) => p.status === status).length
        }));
        return [counts, []];
      }

      // Count product_requests
      if (normalized.startsWith('SELECT COUNT(*) as total FROM product_requests')) {
        return [[{ total: seededProducts.length }], []];
      }

      // Single product_request detail
      if (normalized.includes('FROM product_requests pr') && normalized.includes('WHERE pr.id = ?')) {
        const item = seededProducts.find((p) => p.id === Number(params[0]));
        return [item ? [projectColumns(sql, item)] : [], []];
      }

      // List product_requests
      if (normalized.includes('FROM product_requests')) {
        let rows = [...seededProducts];
        if (normalized.includes('WHERE pr.faculty_id = ?')) {
          rows = rows.filter((p) => p.faculty_id === Number(params[0]));
          if (params.length > 1) {
            const statuses = params.slice(1);
            rows = rows.filter((p) => statuses.includes(p.status));
          }
        } else if (normalized.includes("WHERE pr.status = 'PENDING'")) {
          rows = rows.filter((p) => p.status === 'PENDING');
        } else if (normalized.includes('WHERE pr.status = ?')) {
          rows = rows.filter((p) => p.status === params[0]);
        } else if (normalized.includes('WHERE pr.status IN (?')) {
          rows = rows.filter((p) => params.includes(p.status));
        }
        const paged = applyLimitOffset(sql, rows).map((r) => projectColumns(sql, r));
        return [paged, []];
      }

      // Grouped status counts for leave_applications
      if (normalized.includes('FROM leave_applications la') && normalized.includes('GROUP BY la.status')) {
        const counts = ['PENDING', 'APPROVED', 'REJECTED'].map((status) => ({
          status,
          count: seededLeaves.filter((l) => l.status === status).length
        }));
        return [counts, []];
      }

      // Count leave_applications
      if (normalized.startsWith('SELECT COUNT(*) as total FROM leave_applications')) {
        return [[{ total: seededLeaves.length }], []];
      }

      // Leave adjustments
      if (normalized.includes('FROM leave_adjustments ladj')) {
        return [[], []];
      }

      // Single leave detail
      if (normalized.includes('FROM leave_applications la') && normalized.includes('WHERE la.id = ?')) {
        const item = seededLeaves.find((l) => l.id === Number(params[0]));
        return [item ? [projectColumns(sql, item)] : [], []];
      }

      // List leave_applications
      if (normalized.includes('FROM leave_applications')) {
        let rows = [...seededLeaves];
        if (normalized.includes('WHERE la.faculty_id = ?')) {
          rows = rows.filter((l) => l.faculty_id === Number(params[0]));
          if (params.length > 1) {
            const statuses = params.slice(1);
            rows = rows.filter((l) => statuses.includes(l.status));
          }
        } else if (normalized.includes("WHERE la.status = 'PENDING'")) {
          rows = rows.filter((l) => l.status === 'PENDING');
        } else if (normalized.includes('WHERE la.status = ?')) {
          rows = rows.filter((l) => l.status === params[0]);
        } else if (normalized.includes('WHERE la.status IN (?')) {
          rows = rows.filter((l) => params.includes(l.status));
        }
        const paged = applyLimitOffset(sql, rows).map((r) => projectColumns(sql, r));
        return [paged, []];
      }

      // Admin logs count
      if (normalized.startsWith('SELECT COUNT(*) as total FROM admin_logs')) {
        return [[{ total: seededAdminLogs.length }], []];
      }

      // Admin log by id
      if (normalized.includes('FROM admin_logs al') && normalized.includes('WHERE al.id = ?')) {
        const item = seededAdminLogs.find((l) => l.id === Number(params[0]));
        return [item ? [projectColumns(sql, item)] : [], []];
      }

      // Admin logs list
      if (normalized.includes('FROM admin_logs al')) {
        const paged = applyLimitOffset(sql, seededAdminLogs).map((r) => projectColumns(sql, r));
        return [paged, []];
      }

      // Leave balances (for getUserById)
      if (normalized.includes('FROM leave_balances lb')) {
        return [[], []];
      }

      // Faculty count
      if (normalized.startsWith('SELECT COUNT(*) as total FROM faculty')) {
        const isPending = normalized.includes('f.approved = FALSE');
        const count = isPending
          ? seededFaculty.filter((f) => !f.approved && f.active).length
          : seededFaculty.length;
        return [[{ total: count }], []];
      }

      // Single faculty by id
      if (normalized.includes('FROM faculty f') && normalized.includes('WHERE f.id = ?')) {
        const user = seededFaculty.find((f) => f.id === Number(params[0]));
        return [user ? [projectColumns(sql, user)] : [], []];
      }

      // List faculty
      if (normalized.includes('FROM faculty f')) {
        let rows = [...seededFaculty];
        if (normalized.includes('f.approved = FALSE')) {
          rows = rows.filter((f) => !f.approved && f.active);
        }
        const paged = applyLimitOffset(sql, rows).map((r) => projectColumns(sql, r));
        return [paged, []];
      }

      return [[], []];
    };

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        port = addr.port;
        resolve();
      });
    });
  });

  after(async () => {
    (pool as any).execute = originalExecute;
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await pool.end();
  });

  beforeEach(() => {
    recordedQueries = [];
  });

  it('compresses JSON list responses with gzip when Accept-Encoding: gzip is sent', async () => {
    const res = await makeRequest(port, '/api/admin/product-requests?status=PENDING&limit=25&offset=0', {
      Authorization: `Bearer ${adminToken}`,
      'Accept-Encoding': 'gzip'
    });

    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.ok(Array.isArray(res.json));
    assert.equal(res.json.length, 25);
  });

  it('filters product requests and leaves server-side by status with limit/offset and accurate count headers', async () => {
    const prodRes = await makeRequest(port, '/api/admin/product-requests?status=PENDING&limit=25&offset=0', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(prodRes.status, 200);
    assert.equal(prodRes.json.length, 25);
    assert.ok(prodRes.json.every((r: any) => r.status === 'PENDING'));
    assert.equal(prodRes.headers['x-total-count'], '40');
    assert.equal(prodRes.headers['x-pending-count'], '40');
    assert.equal(prodRes.headers['x-approved-count'], '60');
    assert.equal(prodRes.headers['x-rejected-count'], '50');
    assert.ok(!recordedQueries.some((q) => /SELECT\s+pr\.\*/i.test(q.sql)));

    recordedQueries = [];
    const leaveRes = await makeRequest(port, '/api/leave/pending?status=PENDING&limit=25&offset=0', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(leaveRes.status, 200);
    assert.equal(leaveRes.json.length, 25);
    assert.ok(leaveRes.json.every((r: any) => r.status === 'PENDING'));
    assert.equal(leaveRes.headers['x-total-count'], '35');
    assert.equal(leaveRes.headers['x-approved-count'], '60');
    assert.equal(leaveRes.headers['x-rejected-count'], '55');
    assert.ok(!recordedQueries.some((q) => /SELECT\s+la\.\*/i.test(q.sql)));
  });

  it('supports comma-separated processed statuses for log views without returning PENDING rows', async () => {
    const res = await makeRequest(port, '/api/admin/product-requests?status=APPROVED,REJECTED&limit=25&offset=0', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.length, 25);
    assert.ok(res.json.every((r: any) => r.status === 'APPROVED' || r.status === 'REJECTED'));
    assert.equal(res.headers['x-total-count'], '110');
  });

  it('clamps pageSize=9999 to 100 on /api/admin/logs and /api/admin/users and reports clamped pageSize', async () => {
    const logsRes = await makeRequest(port, '/api/admin/logs?pageSize=9999', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(logsRes.status, 200);
    assert.equal(logsRes.json.pageSize, 100);
    assert.equal(logsRes.json.items.length, 100);
    assert.ok(recordedQueries.some((q) => q.sql.includes('LIMIT 100 OFFSET 0')));

    recordedQueries = [];
    const usersRes = await makeRequest(port, '/api/admin/users?pageSize=9999', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(usersRes.status, 200);
    assert.equal(usersRes.json.pageSize, 100);
    assert.equal(usersRes.json.items.length, 100);
    assert.ok(recordedQueries.some((q) => q.sql.includes('LIMIT 100 OFFSET 0')));
  });

  it('never returns password_hash on /api/admin/pending-faculty, /api/admin/faculty, /api/admin/users, or /api/admin/users/:id', async () => {
    const pendingRes = await makeRequest(port, '/api/admin/pending-faculty?limit=25&offset=0', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(pendingRes.status, 200);
    assert.ok(pendingRes.json.length > 0);
    assert.ok(pendingRes.json.every((u: any) => !('password_hash' in u)));

    const allRes = await makeRequest(port, '/api/admin/faculty?limit=25&offset=0', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(allRes.status, 200);
    assert.equal(allRes.json.length, 25);
    assert.ok(allRes.json.every((u: any) => !('password_hash' in u)));

    const usersRes = await makeRequest(port, '/api/admin/users?page=1&pageSize=25', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(usersRes.status, 200);
    assert.equal(usersRes.json.items.length, 25);
    assert.ok(usersRes.json.items.every((u: any) => !('password_hash' in u)));

    const userDetailRes = await makeRequest(port, '/api/admin/users/1', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(userDetailRes.status, 200);
    assert.equal(userDetailRes.json.id, 1);
    assert.ok(!('password_hash' in userDetailRes.json));
  });

  it('omits payload, before_state, and after_state from /api/admin/logs list but keeps them in /api/admin/logs/:id', async () => {
    const listRes = await makeRequest(port, '/api/admin/logs?page=1&pageSize=10', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.items.length, 10);
    for (const item of listRes.json.items) {
      assert.ok(!('payload' in item));
      assert.ok(!('before_state' in item));
      assert.ok(!('after_state' in item));
    }

    const detailRes = await makeRequest(port, '/api/admin/logs/1', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(detailRes.status, 200);
    assert.ok('payload' in detailRes.json);
    assert.ok('before_state' in detailRes.json);
    assert.ok('after_state' in detailRes.json);
  });

  it('caps sub-queries in /api/dashboard/notifications/list and enforces limit on pending admin endpoints', async () => {
    const notifRes = await makeRequest(port, '/api/dashboard/notifications/list?limit=15&offset=0', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(notifRes.status, 200);
    assert.equal(notifRes.json.notifications.length, 15);
    const subQueries = recordedQueries.filter((q) => q.sql.includes('LIMIT 15'));
    assert.equal(subQueries.length, 3);

    recordedQueries = [];
    const pendingLeaveRes = await makeRequest(port, '/api/admin/pending/leave?pageSize=9999', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(pendingLeaveRes.status, 200);
    assert.ok(recordedQueries.some((q) => q.sql.includes('LIMIT 100 OFFSET 0')));

    recordedQueries = [];
    const pendingProdRes = await makeRequest(port, '/api/admin/pending/product?pageSize=9999', {
      Authorization: `Bearer ${adminToken}`
    });
    assert.equal(pendingProdRes.status, 200);
    assert.ok(recordedQueries.some((q) => q.sql.includes('LIMIT 100 OFFSET 0')));
  });

  it('preserves authentication and role authorization checks', async () => {
    const noAuth = await makeRequest(port, '/api/admin/product-requests');
    assert.equal(noAuth.status, 401);

    const forbidden = await makeRequest(port, '/api/admin/product-requests', {
      Authorization: `Bearer ${facultyToken}`
    });
    assert.equal(forbidden.status, 403);

    const ownProducts = await makeRequest(port, '/api/product-requests/my?limit=10&offset=0', {
      Authorization: `Bearer ${facultyToken}`
    });
    assert.equal(ownProducts.status, 200);
    assert.ok(ownProducts.json.length <= 10);
  });
});
