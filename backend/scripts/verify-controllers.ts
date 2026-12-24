/**
 * End-to-end verification of updated controllers and searchQuery helpers against MySQL.
 *
 * Usage:
 *   DB_HOST=127.0.0.1 DB_USER=root DB_PASSWORD=rootpass DB_NAME=faculty_benchmark npx tsx scripts/verify-controllers.ts
 */

import assert from 'assert';
import {
  buildFullTextSearch,
  buildPrefixLikePattern,
  buildContainsLikePattern,
  escapeLikePattern,
} from '../src/utils/searchQuery.js';
import { pool } from '../src/config/database.js';
import { getMyFiles, adminGetAllFiles } from '../src/controllers/vaultifyController.js';
import { adminGetAllTimetables } from '../src/controllers/timetableFileController.js';
import { getAllUsers } from '../src/controllers/adminUserController.js';
import { getAdminLogs } from '../src/controllers/adminLogsController.js';

interface MockResponse {
  statusCode: number;
  body: any;
  status(code: number): MockResponse;
  json(payload: any): MockResponse;
}

function createMockRes(): MockResponse {
  const res: MockResponse = {
    statusCode: 200,
    body: undefined,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

async function invokeController(
  handler: (req: any, res: any) => Promise<any>,
  query: Record<string, any>,
  user = { id: 1, role: 'SUPER_ADMIN' }
) {
  const req = { query, user };
  const res = createMockRes();
  await handler(req, res);
  return res;
}

function testSearchQueryUnit() {
  console.log('1. Testing searchQuery helpers...');

  assert.strictEqual(buildFullTextSearch(''), null);
  assert.strictEqual(buildFullTextSearch('   '), null);
  assert.strictEqual(buildFullTextSearch(undefined), null);

  // Full-text mode for >= 3 char tokens
  const ft1 = buildFullTextSearch('quantum cryptography');
  assert.deepStrictEqual(ft1, {
    mode: 'fulltext',
    booleanQuery: '+quantum* +cryptography*',
    likePattern: '%quantum cryptography%',
    raw: 'quantum cryptography',
  });

  // Boolean operators are stripped safely
  const ft2 = buildFullTextSearch('+quantum -*"()~@<> syllabus');
  assert.deepStrictEqual(ft2, {
    mode: 'fulltext',
    booleanQuery: '+quantum* +syllabus*',
    likePattern: '%+quantum -*"()~@<> syllabus%',
    raw: '+quantum -*"()~@<> syllabus',
  });

  // Short query (< 3 chars) falls back to LIKE
  const short1 = buildFullTextSearch('AI');
  assert.strictEqual(short1?.mode, 'like');
  assert.strictEqual(short1?.likePattern, '%AI%');

  // Operator-only query falls back to LIKE safely
  const opsOnly = buildFullTextSearch('++--**()~"@><');
  assert.strictEqual(opsOnly?.mode, 'like');

  // Prefix LIKE escaping
  assert.strictEqual(escapeLikePattern('100%_test\\x'), '100\\%\\_test\\\\x');
  assert.strictEqual(buildPrefixLikePattern('LEAVE_'), 'LEAVE\\_%');
  assert.strictEqual(buildPrefixLikePattern('  '), null);
  assert.strictEqual(buildContainsLikePattern('Henderson'), '%Henderson%');

  console.log('   ✅ searchQuery unit tests passed.');
}

async function testControllersAgainstMySql() {
  console.log('2. Testing controllers against live MySQL...');

  // Find a faculty id that owns a "Quantum Cryptography" vault_file
  const [ownerRows]: any = await pool.query(
    `SELECT faculty_id FROM vault_files WHERE archived = FALSE AND title LIKE 'Quantum%' LIMIT 1`
  );
  assert.ok(ownerRows.length > 0, 'Expected seeded Quantum Cryptography vault_file');
  const ownerId = ownerRows[0].faculty_id;

  // --- vaultifyController.getMyFiles ---
  const myFtRes = await invokeController(getMyFiles, { query: 'quantum cryptography', page: '1', pageSize: '10' }, { id: ownerId, role: 'FACULTY' });
  assert.strictEqual(myFtRes.statusCode, 200);
  assert.ok(Array.isArray(myFtRes.body.files) && myFtRes.body.files.length > 0, 'getMyFiles FULLTEXT should return matches');
  assert.strictEqual(typeof myFtRes.body.total, 'number');
  assert.strictEqual(myFtRes.body.page, 1);
  assert.strictEqual(myFtRes.body.pageSize, 10);

  // Short query fallback (< 3 chars)
  const myShortRes = await invokeController(getMyFiles, { query: 'AI' }, { id: ownerId, role: 'FACULTY' });
  assert.strictEqual(myShortRes.statusCode, 200);
  assert.ok(Array.isArray(myShortRes.body.files) && myShortRes.body.files.length > 0, 'getMyFiles short query fallback should match "AI"');

  // --- vaultifyController.adminGetAllFiles ---
  const adminVaultFt = await invokeController(adminGetAllFiles, { query: 'quantum cryptography', page: '1', pageSize: '10' });
  assert.strictEqual(adminVaultFt.statusCode, 200);
  assert.ok(adminVaultFt.body.files.length > 0, 'adminGetAllFiles FULLTEXT should return matches');

  const adminVaultName = await invokeController(adminGetAllFiles, { query: 'Henderson', page: '1', pageSize: '10' });
  assert.strictEqual(adminVaultName.statusCode, 200);
  assert.ok(adminVaultName.body.files.length > 0, 'adminGetAllFiles should still match faculty surname');

  // --- timetableFileController.adminGetAllTimetables ---
  const adminTtFt = await invokeController(adminGetAllTimetables, { query: 'robotics', page: '1', pageSize: '10' });
  assert.strictEqual(adminTtFt.statusCode, 200);
  assert.ok(adminTtFt.body.files.length > 0, 'adminGetAllTimetables FULLTEXT should return matches');

  const adminTtShort = await invokeController(adminGetAllTimetables, { query: 'AI', page: '1', pageSize: '10' });
  assert.strictEqual(adminTtShort.statusCode, 200);
  assert.ok(adminTtShort.body.files.length > 0, 'adminGetAllTimetables short query fallback should match "AI"');

  // --- adminUserController.getAllUsers ---
  const usersEmail = await invokeController(getAllUsers, { query: 'bob.henderson.', page: '1', pageSize: '10' });
  assert.strictEqual(usersEmail.statusCode, 200);
  assert.ok(usersEmail.body.total > 0 && usersEmail.body.items.length > 0, 'getAllUsers email prefix search should match');

  const usersEmp = await invokeController(getAllUsers, { query: 'EMP0001', page: '1', pageSize: '10' });
  assert.strictEqual(usersEmp.statusCode, 200);
  assert.ok(usersEmp.body.total > 0 && usersEmp.body.items.length > 0, 'getAllUsers employee_id prefix search should match');

  const usersSurname = await invokeController(getAllUsers, { query: 'Henderson', page: '1', pageSize: '10' });
  assert.strictEqual(usersSurname.statusCode, 200);
  assert.ok(usersSurname.body.total > 0 && usersSurname.body.items.length > 0, 'getAllUsers mid-word surname search should still match');

  // --- adminLogsController.getAdminLogs ---
  const logsPrefix = await invokeController(getAdminLogs, { action_type: 'LEAVE_', page: '1', pageSize: '20' });
  assert.strictEqual(logsPrefix.statusCode, 200);
  assert.ok(logsPrefix.body.total > 0 && logsPrefix.body.items.length > 0, 'getAdminLogs action_type prefix search should match');
  assert.ok(
    logsPrefix.body.items.every((item: any) => String(item.action_type).startsWith('LEAVE_')),
    'getAdminLogs prefix search should only return actions starting with LEAVE_'
  );

  // --- Security & special-character resilience across ALL endpoints ---
  const adversarialPayloads = [
    "++--**()~\"@><",
    "+quantum -* () \"unclosed",
    "' OR '1'='1",
    "'; DROP TABLE vault_files; --",
    "admin' UNION SELECT 1,2,3 --",
    "100%_wildcard\\test",
    "a",
  ];

  for (const payload of adversarialPayloads) {
    const r1 = await invokeController(getMyFiles, { query: payload }, { id: ownerId, role: 'FACULTY' });
    assert.strictEqual(r1.statusCode, 200, `getMyFiles failed on payload: ${payload}`);

    const r2 = await invokeController(adminGetAllFiles, { query: payload });
    assert.strictEqual(r2.statusCode, 200, `adminGetAllFiles failed on payload: ${payload}`);

    const r3 = await invokeController(adminGetAllTimetables, { query: payload });
    assert.strictEqual(r3.statusCode, 200, `adminGetAllTimetables failed on payload: ${payload}`);

    const r4 = await invokeController(getAllUsers, { query: payload });
    assert.strictEqual(r4.statusCode, 200, `getAllUsers failed on payload: ${payload}`);

    const r5 = await invokeController(getAdminLogs, { action_type: payload });
    assert.strictEqual(r5.statusCode, 200, `getAdminLogs failed on payload: ${payload}`);
  }

  // Confirm tables still intact after SQLi payloads
  const [[{ cnt }]]: any = await pool.query(`SELECT COUNT(*) as cnt FROM vault_files`);
  assert.ok(cnt >= 8000, 'vault_files table must remain intact after SQLi payloads');

  console.log('   ✅ All controller functional, fallback, and security tests passed.');
}

async function main() {
  try {
    testSearchQueryUnit();
    await testControllersAgainstMySql();
    console.log('\n✅ ALL CONTROLLER VERIFICATION TESTS PASSED!');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('❌ Verification failed:', err);
  process.exit(1);
});
