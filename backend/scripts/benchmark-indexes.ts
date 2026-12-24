/**
 * Before-and-after EXPLAIN & latency benchmark + controller verification script.
 *
 * Usage:
 *   DB_HOST=127.0.0.1 DB_USER=root DB_PASSWORD=rootpass npx tsx scripts/benchmark-indexes.ts
 */

import mysql, { Pool, RowDataPacket } from 'mysql2/promise';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';
import {
  buildFullTextSearch,
  buildPrefixLikePattern,
  buildContainsLikePattern,
} from '../src/utils/searchQuery.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_PORT = Number(process.env.DB_PORT || 3306);
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD || 'rootpass';
const DB_NAME = process.env.BENCH_DB_NAME || 'faculty_benchmark';

const ITERATIONS = Number(process.env.BENCH_ITERATIONS || 15);

interface QuerySpec {
  name: string;
  beforeSql: string;
  beforeParams: any[];
  afterSql: string;
  afterParams: any[];
  expectedKeys?: string[];
  disallowFilesortOnTable?: string;
}

interface ExplainSummary {
  tables: string[];
  keys: string[];
  types: string[];
  totalRows: number;
  hasFilesortOnTarget: boolean;
  raw: RowDataPacket[];
}

interface BenchResult {
  name: string;
  beforeMs: number;
  afterMs: number;
  beforeRows: number;
  afterRows: number;
  beforeKeys: string;
  afterKeys: string;
  beforeFilesort: boolean;
  afterFilesort: boolean;
}

async function runSqlFileViaCli(dbName: string, sqlContent: string) {
  // Use mysql client inside docker container if local mysql CLI is not present, or direct mysql CLI
  const tmpFile = `/tmp/bench_${Date.now()}_${Math.random().toString(36).slice(2)}.sql`;
  fs.writeFileSync(tmpFile, sqlContent, 'utf8');
  try {
    try {
      execSync(`which mysql`, { stdio: 'ignore' });
      execSync(
        `mysql -h ${DB_HOST} -P ${DB_PORT} -u${DB_USER} -p${DB_PASSWORD} ${dbName} < ${tmpFile}`,
        { stdio: 'pipe' }
      );
    } catch {
      execSync(
        `docker exec -i mysql-test mysql -u${DB_USER} -p${DB_PASSWORD} ${dbName} < ${tmpFile}`,
        { stdio: 'pipe' }
      );
    }
  } finally {
    fs.unlinkSync(tmpFile);
  }
}

async function seedDatabase(pool: Pool) {
  console.log('Seeding benchmark dataset...');

  const departments = ['Computer Science', 'Physics', 'Mathematics', 'Electrical', 'Mechanical', 'Chemistry'];
  const firstNames = ['Alice', 'Bob', 'Carol', 'David', 'Elena', 'Frank', 'Grace', 'Henry', 'Irene', 'Jack'];
  const lastNames = ['Henderson', 'Patel', 'Nakamura', 'Garcia', 'OConnor', 'Schmidt', 'Kowalski', 'Singh', 'Chen', 'Brooks'];

  // 1. Seed 2,500 faculty rows (mix of active, inactive, deleted, and pending across academic terms)
  const now = Date.now();
  for (let batch = 0; batch < 5; batch++) {
    const facultyValues: any[] = [];
    const placeholders: string[] = [];
    for (let j = 1; j <= 500; j++) {
      const i = batch * 500 + j;
      const empId = `EMP${String(i).padStart(5, '0')}`;
      const fname = firstNames[i % firstNames.length];
      const lname = lastNames[Math.floor(i / firstNames.length) % lastNames.length];
      const name = `Dr. ${fname} ${lname} ${i}`;
      const email = `${fname.toLowerCase()}.${lname.toLowerCase()}.${i}@university.edu`;
      const dept = departments[i % departments.length];
      const approved = i <= 40 ? 0 : 1; // pending approvals
      const active = i % 3 === 0 ? 0 : 1; // ~67% active, ~33% historical inactive
      const deleted = i % 10 === 0 ? 1 : 0; // 10% soft-deleted historical records
      const createdAt = new Date(now - i * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
      placeholders.push('(?, ?, ?, ?, 4, 1, ?, ?, ?, ?, ?, ?, ?)');
      facultyValues.push(
        empId,
        name,
        email,
        '$2b$10$hashplaceholder',
        dept,
        'Assistant Professor',
        '2022-01-15',
        approved,
        active,
        deleted,
        createdAt
      );
    }
    await pool.query(
      `INSERT INTO faculty (employee_id, name, email, password_hash, role_id, faculty_type_id, department, designation, doj, approved, active, deleted, created_at)
       VALUES ${placeholders.join(',')}`,
      facultyValues
    );
  }

  const [facRows] = await pool.query<RowDataPacket[]>(`SELECT id FROM faculty ORDER BY id`);
  const facultyIds = facRows.map((r) => r.id as number);
  const sampleFacultyId = facultyIds[10];
  const adminId = facultyIds[0];

  // 2. Seed leave_balances across 2024, 2025, 2026 for first 500 faculty
  const years = [2024, 2025, 2026];
  const leaveTypes = [1, 2, 3, 6];
  const lbChunks: string[] = [];
  const lbVals: any[] = [];
  for (const fid of facultyIds.slice(0, 500)) {
    for (const yr of years) {
      for (const lt of leaveTypes) {
        lbChunks.push('(?, ?, ?, ?, 0)');
        lbVals.push(fid, lt, yr, 10 + (fid % 5));
      }
    }
  }
  for (let i = 0; i < lbChunks.length; i += 1000) {
    const chunk = lbChunks.slice(i, i + 1000);
    const vals = lbVals.slice(i * 4, (i + 1000) * 4);
    await pool.query(
      `INSERT IGNORE INTO leave_balances (faculty_id, leave_type_id, year, balance, reserved) VALUES ${chunk.join(',')}`,
      vals
    );
  }

  // 3. Seed 8,000 leave_applications (mostly historical APPROVED/REJECTED, ~4% PENDING)
  const statuses = ['APPROVED', 'REJECTED', 'CANCELLED', 'DELETED'];
  for (let batch = 0; batch < 8; batch++) {
    const ch: string[] = [];
    const vs: any[] = [];
    for (let j = 0; j < 1000; j++) {
      const idx = batch * 1000 + j;
      const fid = facultyIds[idx % facultyIds.length];
      const status = idx % 25 === 0 ? 'PENDING' : statuses[idx % statuses.length];
      const createdAt = new Date(now - idx * 600_000).toISOString().slice(0, 19).replace('T', ' ');
      ch.push('(?, 1, ?, ?, 2, ?, ?, ?)');
      vs.push(fid, '2025-05-01', '2025-05-02', `Leave reason ${idx}`, status, createdAt);
    }
    await pool.query(
      `INSERT INTO leave_applications (faculty_id, leave_type_id, start_date, end_date, total_days, reason, status, created_at)
       VALUES ${ch.join(',')}`,
      vs
    );
  }

  // 4. Seed 8,000 product_requests (mostly historical APPROVED/REJECTED, ~4% PENDING)
  for (let batch = 0; batch < 8; batch++) {
    const ch: string[] = [];
    const vs: any[] = [];
    for (let j = 0; j < 1000; j++) {
      const idx = batch * 1000 + j;
      const fid = facultyIds[idx % facultyIds.length];
      const status = idx % 25 === 0 ? 'PENDING' : statuses[idx % statuses.length];
      const createdAt = new Date(now - idx * 600_000).toISOString().slice(0, 19).replace('T', ' ');
      ch.push('(?, ?, 1, ?, ?, ?)');
      vs.push(fid, `Lab Equipment ${idx}`, `Need for lab ${idx}`, status, createdAt);
    }
    await pool.query(
      `INSERT INTO product_requests (faculty_id, item_name, quantity, reason, status, created_at)
       VALUES ${ch.join(',')}`,
      vs
    );
  }

  // 5. Seed 8,000 vault_files with varied titles & descriptions
  const topics = [
    'Annual Performance Report',
    'Course Syllabus Document',
    'Patent Filing Receipt',
    'Conference Workshop Certificate',
    'Department Meeting Minutes',
    'Grant Proposal Draft',
    'Laboratory Safety Manual',
    'Faculty Appraisal Summary',
  ];
  for (let batch = 0; batch < 8; batch++) {
    const ch: string[] = [];
    const vs: any[] = [];
    for (let j = 0; j < 1000; j++) {
      const idx = batch * 1000 + j;
      const fid = facultyIds[idx % facultyIds.length];
      const isSpecial = idx % 400 === 0;
      const title = isSpecial
        ? `Quantum Cryptography Syllabus ${idx}`
        : `${topics[idx % topics.length]} ${idx}`;
      const desc = isSpecial
        ? `Detailed quantum cryptography curriculum and AI lab notes #${idx}`
        : `Standard academic archive document number ${idx} for term review`;
      const archived = isSpecial ? 0 : (idx % 4 === 0 ? 1 : 0);
      const uploadedAt = new Date(now - idx * 300_000).toISOString().slice(0, 19).replace('T', ' ');
      ch.push('(?, 1, ?, ?, ?, ?, 128, ?, ?, ?)');
      vs.push(fid, title, desc, `file_${idx}.pdf`, `orig_${idx}.pdf`, 'application/pdf', uploadedAt, archived);
    }
    await pool.query(
      `INSERT INTO vault_files (faculty_id, category_id, title, description, filename, original_filename, file_size_kb, mime_type, uploaded_at, archived)
       VALUES ${ch.join(',')}`,
      vs
    );
  }

  // 6. Seed 5,000 timetable_files
  for (let batch = 0; batch < 5; batch++) {
    const ch: string[] = [];
    const vs: any[] = [];
    for (let j = 0; j < 1000; j++) {
      const idx = batch * 1000 + j;
      const fid = facultyIds[idx % facultyIds.length];
      const isSpecial = idx % 250 === 0;
      const title = isSpecial
        ? `Robotics Semester Timetable ${idx}`
        : `Department Schedule Version ${idx}`;
      const desc = isSpecial
        ? `Autonomous robotics laboratory timetable and AI slot allocation #${idx}`
        : `Regular weekly timetable schedule for semester ${idx % 8 + 1}`;
      const isActive = isSpecial ? 1 : (idx % 3 === 0 ? 0 : 1);
      const createdAt = new Date(now - idx * 300_000).toISOString().slice(0, 19).replace('T', ' ');
      ch.push('(?, ?, ?, 64, ?, ?, ?, 2026, ?, ?, ?)');
      vs.push(fid, `tt_${idx}.pdf`, `stored_tt_${idx}.pdf`, 'application/pdf', title, desc, `Sem ${idx % 8 + 1}`, isActive, createdAt);
    }
    await pool.query(
      `INSERT INTO timetable_files (uploaded_by, original_filename, stored_filename, file_size_kb, mime_type, title, description, year, semester, is_active, created_at)
       VALUES ${ch.join(',')}`,
      vs
    );
  }

  // 7. Seed 10,000 admin_logs
  const actions = [
    'CREATE_USER',
    'UPDATE_USER',
    'DELETE_USER',
    'LEAVE_APPROVE',
    'LEAVE_REJECT',
    'PRODUCT_APPROVE',
    'PRODUCT_REJECT',
    'ASSIGN_TIMETABLE',
    'FACULTY_APPROVE',
    'UPDATE_LEAVE_BALANCE',
  ];
  const adminIds = facultyIds.slice(0, 5);
  for (let batch = 0; batch < 10; batch++) {
    const ch: string[] = [];
    const vs: any[] = [];
    for (let j = 0; j < 1000; j++) {
      const idx = batch * 1000 + j;
      const aid = adminIds[idx % adminIds.length];
      const action = actions[idx % actions.length];
      const createdAt = new Date(now - idx * 120_000).toISOString().slice(0, 19).replace('T', ' ');
      ch.push('(?, ?, ?, ?, ?)');
      vs.push(aid, action, 'faculty', facultyIds[idx % facultyIds.length], createdAt);
    }
    await pool.query(
      `INSERT INTO admin_logs (admin_id, action_type, resource_type, resource_id, created_at)
       VALUES ${ch.join(',')}`,
      vs
    );
  }

  await analyzeAllTables(pool);
  console.log('Seed complete.');
  return { sampleFacultyId, adminId };
}

async function analyzeAllTables(pool: Pool) {
  const tables = [
    'faculty',
    'leave_balances',
    'leave_applications',
    'product_requests',
    'vault_files',
    'timetable_files',
    'admin_logs',
  ];
  for (const t of tables) {
    await pool.query(`ANALYZE TABLE ${t}`);
  }
}

async function explainQuery(
  pool: Pool,
  sql: string,
  params: any[],
  targetTable?: string
): Promise<ExplainSummary> {
  const [rows] = await pool.execute<RowDataPacket[]>(`EXPLAIN ${sql}`, params);
  const tables = rows.map((r) => String(r.table || ''));
  const keys = rows.map((r) => String(r.key || 'NULL'));
  const types = rows.map((r) => String(r.type || ''));
  const totalRows = rows.reduce((acc, r) => acc + (Number(r.rows) || 0), 0);
  const hasFilesortOnTarget = rows.some((r) => {
    const extra = String(r.Extra || '');
    if (!extra.includes('Using filesort')) return false;
    if (!targetTable) return true;
    return String(r.table || '') === targetTable;
  });
  return { tables, keys, types, totalRows, hasFilesortOnTarget, raw: rows };
}

async function timeQuery(pool: Pool, sql: string, params: any[]): Promise<number> {
  // Warmup
  await pool.execute(sql, params);
  const start = process.hrtime.bigint();
  for (let i = 0; i < ITERATIONS; i++) {
    await pool.execute(sql, params);
  }
  const elapsedNs = Number(process.hrtime.bigint() - start);
  return elapsedNs / 1e6 / ITERATIONS;
}

async function main() {
  const rootConn = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
  });

  await rootConn.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``);
  await rootConn.query(`CREATE DATABASE \`${DB_NAME}\``);
  await rootConn.end();

  // Load pre-change schema from git main
  const preChangeSchema = execSync('git show main:database/schema.sql', {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
    .replace(/CREATE DATABASE IF NOT EXISTS faculty_management;/g, '')
    .replace(/USE faculty_management;/g, '');

  await runSqlFileViaCli(DB_NAME, preChangeSchema);

  const pool = mysql.createPool({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: DB_NAME,
    connectionLimit: 5,
  });

  try {
    const { sampleFacultyId, adminId } = await seedDatabase(pool);
    const ftVault = buildFullTextSearch('quantum cryptography')!;
    const ftTimetable = buildFullTextSearch('robotics')!;
    const emailPrefix = buildPrefixLikePattern('alice.henderson.1')!;
    const empPrefix = buildPrefixLikePattern('EMP0004')!;
    const nameContains = buildContainsLikePattern('Henderson')!;
    const actionPrefix = buildPrefixLikePattern('LEAVE_')!;

    const queries: QuerySpec[] = [
      {
        name: '1. Pending faculty queue (adminController.getPendingFaculty)',
        beforeSql: `SELECT f.*, ft.name as faculty_type_name FROM faculty f JOIN faculty_types ft ON f.faculty_type_id = ft.id WHERE f.approved = FALSE AND f.active = TRUE ORDER BY f.created_at ASC`,
        beforeParams: [],
        afterSql: `SELECT f.*, ft.name as faculty_type_name FROM faculty f JOIN faculty_types ft ON f.faculty_type_id = ft.id WHERE f.approved = FALSE AND f.active = TRUE ORDER BY f.created_at ASC`,
        afterParams: [],
        expectedKeys: ['idx_approved_active_created'],
        disallowFilesortOnTable: 'f',
      },
      {
        name: '2. Active faculty list sorted (adminUserController.getAllUsers)',
        beforeSql: `SELECT f.*, r.name as role_name, ft.name as faculty_type_name FROM faculty f JOIN roles r ON f.role_id = r.id JOIN faculty_types ft ON f.faculty_type_id = ft.id WHERE f.deleted = FALSE AND f.active = TRUE ORDER BY f.approved ASC, f.name LIMIT 25 OFFSET 0`,
        beforeParams: [],
        afterSql: `SELECT f.*, r.name as role_name, ft.name as faculty_type_name FROM faculty f JOIN roles r ON f.role_id = r.id JOIN faculty_types ft ON f.faculty_type_id = ft.id WHERE f.deleted = FALSE AND f.active = TRUE ORDER BY f.approved ASC, f.name LIMIT 25 OFFSET 0`,
        afterParams: [],
        expectedKeys: ['idx_deleted_active_approved_name'],
        disallowFilesortOnTable: 'f',
      },
      {
        name: '3. Pending leave queue (dashboardController / adminUserController)',
        beforeSql: `SELECT la.*, f.name FROM leave_applications la JOIN faculty f ON la.faculty_id = f.id WHERE la.status = 'PENDING' ORDER BY la.created_at DESC LIMIT 25`,
        beforeParams: [],
        afterSql: `SELECT la.*, f.name FROM leave_applications la JOIN faculty f ON la.faculty_id = f.id WHERE la.status = 'PENDING' ORDER BY la.created_at DESC LIMIT 25`,
        afterParams: [],
        expectedKeys: ['idx_status_created'],
        disallowFilesortOnTable: 'la',
      },
      {
        name: '4. Faculty pending leaves (leaveController / dashboardController)',
        beforeSql: `SELECT la.* FROM leave_applications la WHERE la.faculty_id = ? AND la.status = 'PENDING' ORDER BY la.created_at DESC`,
        beforeParams: [sampleFacultyId],
        afterSql: `SELECT la.* FROM leave_applications la WHERE la.faculty_id = ? AND la.status = 'PENDING' ORDER BY la.created_at DESC`,
        afterParams: [sampleFacultyId],
        expectedKeys: ['idx_faculty_status_created'],
        disallowFilesortOnTable: 'la',
      },
      {
        name: '5. Leave carry-forward year-first scan (sp_carry_forward_leaves)',
        beforeSql: `SELECT lb.faculty_id, lb.leave_type_id, lb.balance FROM leave_balances lb WHERE lb.year = 2025`,
        beforeParams: [],
        afterSql: `SELECT lb.faculty_id, lb.leave_type_id, lb.balance FROM leave_balances lb WHERE lb.year = 2025`,
        afterParams: [],
        expectedKeys: ['idx_year_faculty'],
      },
      {
        name: '6. Pending product requests (dashboardController / adminUserController)',
        beforeSql: `SELECT pr.*, f.name FROM product_requests pr JOIN faculty f ON pr.faculty_id = f.id WHERE pr.status = 'PENDING' ORDER BY pr.created_at DESC LIMIT 25`,
        beforeParams: [],
        afterSql: `SELECT pr.*, f.name FROM product_requests pr JOIN faculty f ON pr.faculty_id = f.id WHERE pr.status = 'PENDING' ORDER BY pr.created_at DESC LIMIT 25`,
        afterParams: [],
        expectedKeys: ['idx_status_created'],
        disallowFilesortOnTable: 'pr',
      },
      {
        name: '7. Faculty pending products (productController / dashboardController)',
        beforeSql: `SELECT pr.* FROM product_requests pr WHERE pr.faculty_id = ? AND pr.status = 'PENDING' ORDER BY pr.created_at DESC`,
        beforeParams: [sampleFacultyId],
        afterSql: `SELECT pr.* FROM product_requests pr WHERE pr.faculty_id = ? AND pr.status = 'PENDING' ORDER BY pr.created_at DESC`,
        afterParams: [sampleFacultyId],
        expectedKeys: ['idx_faculty_status_created'],
        disallowFilesortOnTable: 'pr',
      },
      {
        name: '8. My Vaultify files paginated (vaultifyController.getMyFiles)',
        beforeSql: `SELECT vf.id, vf.title, vf.uploaded_at FROM vault_files vf WHERE vf.faculty_id = ? AND vf.archived = FALSE ORDER BY vf.uploaded_at DESC LIMIT 20 OFFSET 0`,
        beforeParams: [sampleFacultyId],
        afterSql: `SELECT vf.id, vf.title, vf.uploaded_at FROM vault_files vf WHERE vf.faculty_id = ? AND vf.archived = FALSE ORDER BY vf.uploaded_at DESC LIMIT 20 OFFSET 0`,
        afterParams: [sampleFacultyId],
        expectedKeys: ['idx_faculty_archived_uploaded'],
        disallowFilesortOnTable: 'vf',
      },
      {
        name: '9. Admin all Vaultify files paginated (vaultifyController.adminGetAllFiles)',
        beforeSql: `SELECT vf.id, vf.title, vf.uploaded_at, f.name FROM vault_files vf JOIN faculty f ON vf.faculty_id = f.id WHERE vf.archived = FALSE ORDER BY vf.uploaded_at DESC LIMIT 20 OFFSET 0`,
        beforeParams: [],
        afterSql: `SELECT vf.id, vf.title, vf.uploaded_at, f.name FROM vault_files vf JOIN faculty f ON vf.faculty_id = f.id WHERE vf.archived = FALSE ORDER BY vf.uploaded_at DESC LIMIT 20 OFFSET 0`,
        afterParams: [],
        expectedKeys: ['idx_archived_uploaded'],
        disallowFilesortOnTable: 'vf',
      },
      {
        name: '10. My timetables paginated (timetableFileController.getMyTimetables)',
        beforeSql: `SELECT id, title, created_at FROM timetable_files WHERE uploaded_by = ? AND is_active = TRUE ORDER BY created_at DESC LIMIT 20 OFFSET 0`,
        beforeParams: [sampleFacultyId],
        afterSql: `SELECT id, title, created_at FROM timetable_files WHERE uploaded_by = ? AND is_active = TRUE ORDER BY created_at DESC LIMIT 20 OFFSET 0`,
        afterParams: [sampleFacultyId],
        expectedKeys: ['idx_uploaded_active_created'],
        disallowFilesortOnTable: 'timetable_files',
      },
      {
        name: '11. Admin all timetables paginated (timetableFileController.adminGetAllTimetables)',
        beforeSql: `SELECT tf.id, tf.title, tf.created_at, f.name FROM timetable_files tf JOIN faculty f ON tf.uploaded_by = f.id WHERE tf.is_active = TRUE ORDER BY tf.created_at DESC LIMIT 20 OFFSET 0`,
        beforeParams: [],
        afterSql: `SELECT tf.id, tf.title, tf.created_at, f.name FROM timetable_files tf JOIN faculty f ON tf.uploaded_by = f.id WHERE tf.is_active = TRUE ORDER BY tf.created_at DESC LIMIT 20 OFFSET 0`,
        afterParams: [],
        expectedKeys: ['idx_active_created'],
        disallowFilesortOnTable: 'tf',
      },
      {
        name: '12. Vaultify FULLTEXT search (vaultifyController.getMyFiles)',
        beforeSql: `SELECT vf.id, vf.title FROM vault_files vf WHERE vf.faculty_id = ? AND vf.archived = FALSE AND (vf.title LIKE ? OR vf.description LIKE ?) ORDER BY vf.uploaded_at DESC LIMIT 20`,
        beforeParams: [sampleFacultyId, '%quantum cryptography%', '%quantum cryptography%'],
        afterSql: `SELECT vf.id, vf.title FROM vault_files vf WHERE vf.faculty_id = ? AND vf.archived = FALSE AND MATCH(vf.title, vf.description) AGAINST(? IN BOOLEAN MODE) ORDER BY vf.uploaded_at DESC LIMIT 20`,
        afterParams: [sampleFacultyId, ftVault.mode === 'fulltext' ? ftVault.booleanQuery : ''],
        expectedKeys: ['ft_title_description'],
      },
      {
        name: '13. Admin Vaultify FULLTEXT search (vaultifyController.adminGetAllFiles)',
        beforeSql: `SELECT vf.id, vf.title, vf.uploaded_at, f.name FROM vault_files vf JOIN faculty f ON vf.faculty_id = f.id WHERE vf.archived = FALSE AND (vf.title LIKE ? OR vf.description LIKE ? OR f.name LIKE ?) ORDER BY vf.uploaded_at DESC LIMIT 20`,
        beforeParams: ['%quantum cryptography%', '%quantum cryptography%', '%quantum cryptography%'],
        afterSql: `(SELECT vf.id, vf.title, vf.uploaded_at, f.name FROM vault_files vf JOIN faculty f ON vf.faculty_id = f.id WHERE vf.archived = FALSE AND MATCH(vf.title, vf.description) AGAINST(? IN BOOLEAN MODE)) UNION (SELECT vf.id, vf.title, vf.uploaded_at, f.name FROM vault_files vf JOIN faculty f ON vf.faculty_id = f.id WHERE vf.archived = FALSE AND f.name LIKE ?) ORDER BY uploaded_at DESC LIMIT 20`,
        afterParams: [ftVault.mode === 'fulltext' ? ftVault.booleanQuery : '', ftVault.likePattern],
        expectedKeys: ['ft_title_description'],
      },
      {
        name: '14. Admin Timetables FULLTEXT search (timetableFileController.adminGetAllTimetables)',
        beforeSql: `SELECT tf.id, tf.title, tf.created_at, f.name FROM timetable_files tf JOIN faculty f ON tf.uploaded_by = f.id WHERE tf.is_active = TRUE AND (tf.title LIKE ? OR tf.description LIKE ? OR f.name LIKE ?) ORDER BY tf.created_at DESC LIMIT 20`,
        beforeParams: ['%robotics%', '%robotics%', '%robotics%'],
        afterSql: `(SELECT tf.id, tf.title, tf.created_at, f.name FROM timetable_files tf JOIN faculty f ON tf.uploaded_by = f.id WHERE tf.is_active = TRUE AND MATCH(tf.title, tf.description) AGAINST(? IN BOOLEAN MODE)) UNION (SELECT tf.id, tf.title, tf.created_at, f.name FROM timetable_files tf JOIN faculty f ON tf.uploaded_by = f.id WHERE tf.is_active = TRUE AND f.name LIKE ?) ORDER BY created_at DESC LIMIT 20`,
        afterParams: [ftTimetable.mode === 'fulltext' ? ftTimetable.booleanQuery : '', ftTimetable.likePattern],
        expectedKeys: ['ft_title_desc'],
      },
      {
        name: '15. Admin user prefix search on email/employee_id (adminUserController.getAllUsers)',
        beforeSql: `SELECT f.id FROM faculty f JOIN roles r ON f.role_id = r.id WHERE f.deleted = FALSE AND f.active = TRUE AND (f.name LIKE ? OR f.email LIKE ? OR f.employee_id LIKE ?)`,
        beforeParams: ['%alice.henderson.1%', '%alice.henderson.1%', '%alice.henderson.1%'],
        afterSql: `SELECT f.id FROM faculty f JOIN roles r ON f.role_id = r.id WHERE f.deleted = FALSE AND f.active = TRUE AND (f.email LIKE ? OR f.employee_id LIKE ?) UNION SELECT f.id FROM faculty f JOIN roles r ON f.role_id = r.id WHERE f.deleted = FALSE AND f.active = TRUE AND f.name LIKE ?`,
        afterParams: [emailPrefix, emailPrefix, nameContains],
        expectedKeys: ['email', 'idx_email', 'employee_id', 'idx_employee_id'],
      },
      {
        name: '16. Admin user prefix search on employee_id (adminUserController.getAllUsers)',
        beforeSql: `SELECT f.id FROM faculty f WHERE f.employee_id LIKE ?`,
        beforeParams: ['%EMP0004%'],
        afterSql: `SELECT f.id FROM faculty f WHERE f.employee_id LIKE ?`,
        afterParams: [empPrefix],
        expectedKeys: ['employee_id', 'idx_employee_id'],
      },
      {
        name: '17. Admin logs prefix search (adminLogsController.getAdminLogs)',
        beforeSql: `SELECT al.*, f.name FROM admin_logs al LEFT JOIN faculty f ON f.id = al.admin_id WHERE al.admin_id = ? AND al.action_type LIKE ? ORDER BY al.created_at DESC LIMIT 50`,
        beforeParams: [adminId, '%LEAVE_%'],
        afterSql: `SELECT al.*, f.name FROM admin_logs al LEFT JOIN faculty f ON f.id = al.admin_id WHERE al.admin_id = ? AND al.action_type LIKE ? ORDER BY al.created_at DESC LIMIT 50`,
        afterParams: [adminId, actionPrefix],
        expectedKeys: ['idx_admin_action'],
      },
    ];

    // Measure BEFORE
    console.log('\n--- Measuring BEFORE (baseline schema & queries) ---');
    const beforeStats = new Map<string, { ms: number; explain: ExplainSummary }>();
    for (const q of queries) {
      const explain = await explainQuery(pool, q.beforeSql, q.beforeParams, q.disallowFilesortOnTable);
      const ms = await timeQuery(pool, q.beforeSql, q.beforeParams);
      beforeStats.set(q.name, { ms, explain });
    }

    // Apply idempotent migration TWICE
    console.log('\n--- Applying 001_add_composite_indexes.sql (twice to verify idempotency) ---');
    const migrationSql = fs.readFileSync(
      path.join(REPO_ROOT, 'database/migrations/001_add_composite_indexes.sql'),
      'utf8'
    );
    await runSqlFileViaCli(DB_NAME, migrationSql);
    await runSqlFileViaCli(DB_NAME, migrationSql);
    await analyzeAllTables(pool);
    console.log('Migration applied twice cleanly!');

    // Measure AFTER
    console.log('\n--- Measuring AFTER (composite indexes & indexed search queries) ---');
    const results: BenchResult[] = [];
    const failures: string[] = [];

    for (const q of queries) {
      const before = beforeStats.get(q.name)!;
      const afterExplain = await explainQuery(pool, q.afterSql, q.afterParams, q.disallowFilesortOnTable);
      const afterMs = await timeQuery(pool, q.afterSql, q.afterParams);

      results.push({
        name: q.name,
        beforeMs: Number(before.ms.toFixed(3)),
        afterMs: Number(afterMs.toFixed(3)),
        beforeRows: before.explain.totalRows,
        afterRows: afterExplain.totalRows,
        beforeKeys: before.explain.keys.join(', '),
        afterKeys: afterExplain.keys.join(', '),
        beforeFilesort: before.explain.hasFilesortOnTarget,
        afterFilesort: afterExplain.hasFilesortOnTarget,
      });

      if (q.expectedKeys && q.expectedKeys.length > 0) {
        const usedKeys = afterExplain.keys.join(',');
        const matched = q.expectedKeys.some((ek) => usedKeys.includes(ek));
        if (!matched) {
          failures.push(
            `[KEY MISMATCH] ${q.name}: expected one of [${q.expectedKeys.join(', ')}], got [${afterExplain.keys.join(', ')}]`
          );
        }
      }
      if (q.disallowFilesortOnTable && afterExplain.hasFilesortOnTarget) {
        failures.push(
          `[FILESORT] ${q.name}: unexpected Using filesort on table '${q.disallowFilesortOnTable}'`
        );
      }
    }

    console.log('\n=== BEFORE vs AFTER BENCHMARK SUMMARY ===');
    for (const r of results) {
      const speedup = r.afterMs > 0 ? (r.beforeMs / r.afterMs).toFixed(2) : 'inf';
      console.log(`\n${r.name}`);
      console.log(`  Latency (ms):  ${r.beforeMs} ms -> ${r.afterMs} ms (${speedup}x)`);
      console.log(`  Examined rows: ${r.beforeRows} -> ${r.afterRows}`);
      console.log(`  Keys used:     [${r.beforeKeys}] -> [${r.afterKeys}]`);
      console.log(`  Filesort:      ${r.beforeFilesort} -> ${r.afterFilesort}`);
    }

    if (failures.length > 0) {
      console.error('\n❌ ASSERTION FAILURES:');
      for (const f of failures) console.error('  -', f);
      process.exitCode = 1;
    } else {
      console.log('\n✅ ALL EXPLAIN INDEX & FILESORT ASSERTIONS PASSED!');
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
