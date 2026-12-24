import { Response } from 'express';
import { pool } from '../config/database.js';
import { AuthRequest } from '../middleware/auth.js';
import { RowDataPacket, ResultSetHeader } from 'mysql2';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildFullTextSearch } from '../utils/searchQuery.js';
import {
  fileExists,
  streamFileToResponse,
  unlinkIfExists,
} from '../utils/fileUtils.js';
import {
  UploadValidationError,
  validateUploadedFile,
} from '../middleware/upload.js';
import {
  applyDownloadHeaders,
  applyPreviewHeaders,
  resolveDownloadMimeType,
  resolvePreviewMimeType,
  resolveUploadedMimeType,
} from '../utils/fileSecurity.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const UPLOAD_BASE = path.join(__dirname, '../../uploads/timetables');

export const ALLOWED_TIMETABLE_VISIBILITIES = new Set(['PRIVATE', 'DEPARTMENT', 'PUBLIC']);

const canAccessTimetableFile = (
  file: RowDataPacket,
  userId: number,
  userRole: string
): boolean => {
  const isOwner = file.uploaded_by === userId;
  const isAdmin = userRole === 'ADMIN' || userRole === 'SUPER_ADMIN';
  const isPublic = file.visibility === 'PUBLIC';
  const isDepartment =
    file.visibility === 'DEPARTMENT' &&
    typeof file.department === 'string' &&
    file.department.trim().length > 0 &&
    file.department === file.user_department;
  const isAssigned =
    file.assigned_timetable_file_id !== null &&
    file.assigned_timetable_file_id !== undefined &&
    file.assigned_timetable_file_id === file.id;

  return isOwner || isAdmin || isPublic || isDepartment || isAssigned;
};

export const uploadTimetable = async (req: AuthRequest, res: Response) => {
  const file = req.file;
  let finalPath: string | null = null;
  let dbInserted = false;

  try {
    const facultyId = req.user!.id;
    const { title, description, year, semester, visibility = 'PRIVATE' } = req.body;

    if (!file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    if (typeof visibility !== 'string' || !ALLOWED_TIMETABLE_VISIBILITIES.has(visibility)) {
      await unlinkIfExists(file.path).catch(() => {});
      return res.status(400).json({
        error: 'Invalid visibility. Must be one of: PRIVATE, DEPARTMENT, PUBLIC',
      });
    }

    const validated = await validateUploadedFile(file);

    const uuid = crypto.randomUUID();
    const ext = path.extname(file.originalname);
    const storedFilename = `${uuid}_v1${ext}`;

    const facultyDir = resolveContainedPath(
      UPLOAD_BASE,
      facultyId.toString(),
      parsedYear.storageYear
    );
    finalPath = resolveContainedPath(facultyDir, storedFilename);
    await fs.promises.mkdir(facultyDir, { recursive: true });
    await fs.promises.rename(file.path, finalPath);

    const verifiedMimeType = await resolveUploadedMimeType(finalPath, file.mimetype);
    const fileSizeKb = Math.round(file.size / 1024);

    const [result] = await pool.execute<ResultSetHeader>(
      `INSERT INTO timetable_files (uploaded_by, original_filename, stored_filename, file_size_kb, 
       mime_type, title, description, year, semester, visibility) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [facultyId, file.originalname, storedFilename, fileSizeKb, file.mimetype, 
       title, description || null, parsedYear.year, semester || null, visibility]
    );
    dbInserted = true;

    await pool.execute(
      `INSERT INTO timetable_access_logs (file_id, action, performed_by, ip_address, user_agent) 
       VALUES (?, 'UPLOAD', ?, ?, ?)`,
      [result.insertId, facultyId, req.ip, req.get('user-agent')]
    );

    res.json({ 
      fileId: result.insertId, 
      title, 
      version: 1,
      message: 'Timetable uploaded successfully' 
    });
  } catch (error: any) {
    if (file?.path) {
      await unlinkIfExists(file.path).catch(() => {});
    }
    if (finalPath && !dbInserted) {
      await unlinkIfExists(finalPath).catch(() => {});
    }
    if (error instanceof PathContainmentError) {
      return res.status(400).json({ error: 'Invalid file path' });
    }
    console.error('Upload error:', error);
    res.status(500).json({ error: error.message });
  }
};

export const getMyTimetables = async (req: AuthRequest, res: Response) => {
  try {
    const facultyId = req.user!.id;
    const { year, semester, page = 1, pageSize = 20 } = req.query;
    const offset = (Number(page) - 1) * Number(pageSize);

    let sql = `
      SELECT id, title, description, original_filename, file_size_kb, mime_type, 
             year, semester, visibility, version, is_active, created_at
      FROM timetable_files
      WHERE uploaded_by = ? AND is_active = TRUE
    `;
    const params: any[] = [facultyId];

    if (year) {
      sql += ` AND year = ?`;
      params.push(year);
    }
    if (semester) {
      sql += ` AND semester = ?`;
      params.push(semester);
    }

    sql += ` ORDER BY created_at DESC LIMIT ${Number(pageSize)} OFFSET ${offset}`;

    const [[files], [countResult]] = await Promise.all([
      pool.execute<RowDataPacket[]>(sql, [...params]),
      pool.execute<RowDataPacket[]>(
        `SELECT COUNT(*) as total FROM timetable_files WHERE uploaded_by = ? AND is_active = TRUE`,
        [facultyId]
      )
    ]);

    res.json({ 
      files, 
      total: countResult[0].total,
      page: Number(page),
      pageSize: Number(pageSize)
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const downloadTimetable = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const userId = req.user!.id;
    const userRole = req.user!.role;

    const [files] = await pool.execute<RowDataPacket[]>(
      `SELECT tf.*, f.department, uf.department AS user_department, uf.assigned_timetable_file_id
       FROM timetable_files tf 
       JOIN faculty f ON tf.uploaded_by = f.id 
       JOIN faculty uf ON uf.id = ?
       WHERE tf.id = ?`,
      [userId, id]
    );

    if (files.length === 0) {
      return res.status(404).json({ error: 'File not found' });
    }

    const file = files[0];

    if (!canAccessTimetableFile(file, userId, userRole)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const year = file.year || new Date(file.created_at).getFullYear();
    const filePath = resolveContainedPath(
      UPLOAD_BASE,
      file.uploaded_by.toString(),
      year.toString(),
      file.stored_filename
    );

    if (!(await fileExists(filePath))) {
      return res.status(404).json({ error: 'File not found on disk' });
    }

    const downloadMimeType = await resolveDownloadMimeType(filePath, file.mime_type);

    await pool.execute(
      `INSERT INTO timetable_access_logs (file_id, action, performed_by, ip_address, user_agent) 
       VALUES (?, 'DOWNLOAD', ?, ?, ?)`,
      [id, userId, req.ip, req.get('user-agent')]
    );

    applyDownloadHeaders(res, downloadMimeType, file.original_filename);
    
    streamFileToResponse(filePath, res);
  } catch (error: any) {
    if (error instanceof PathContainmentError) {
      return res.status(400).json({ error: 'Invalid file path' });
    }
    res.status(500).json({ error: error.message });
  }
};

export const previewTimetable = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const userId = req.user!.id;
    const userRole = req.user!.role;

    const [files] = await pool.execute<RowDataPacket[]>(
      `SELECT tf.*, f.department, uf.department AS user_department, uf.assigned_timetable_file_id
       FROM timetable_files tf 
       JOIN faculty f ON tf.uploaded_by = f.id 
       JOIN faculty uf ON uf.id = ?
       WHERE tf.id = ?`,
      [userId, id]
    );

    if (files.length === 0) {
      return res.status(404).json({ error: 'File not found' });
    }

    const file = files[0];

    if (!canAccessTimetableFile(file, userId, userRole)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const year = file.year || new Date(file.created_at).getFullYear();
    const filePath = resolveContainedPath(
      UPLOAD_BASE,
      file.uploaded_by.toString(),
      year.toString(),
      file.stored_filename
    );

    if (!(await fileExists(filePath))) {
      return res.status(404).json({ error: 'File not found on disk' });
    }

    const verifiedMimeType = await resolvePreviewMimeType(filePath, file.mime_type);
    if (!verifiedMimeType) {
      return res.status(415).json({ error: 'Preview not available for this file type' });
    }

    await pool.execute(
      `INSERT INTO timetable_access_logs (file_id, action, performed_by, ip_address, user_agent) 
       VALUES (?, 'VIEW', ?, ?, ?)`,
      [id, userId, req.ip, req.get('user-agent')]
    );

    applyPreviewHeaders(res, verifiedMimeType, file.original_filename);
    
    streamFileToResponse(filePath, res);
  } catch (error: any) {
    if (error instanceof PathContainmentError) {
      return res.status(400).json({ error: 'Invalid file path' });
    }
    res.status(500).json({ error: error.message });
  }
};

export const adminGetAllTimetables = async (req: AuthRequest, res: Response) => {
  try {
    const { facultyId, query, page = 1, pageSize = 20 } = req.query;
    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const pageSizeNum = Math.max(1, parseInt(pageSize as string, 10) || 20);
    const offset = (pageNum - 1) * pageSizeNum;

    const selectClause = `
      SELECT tf.id, tf.title, tf.description, tf.original_filename, tf.file_size_kb, 
             tf.mime_type, tf.year, tf.semester, tf.visibility, tf.version, tf.created_at,
             f.id as faculty_id, f.name as faculty_name, f.department, f.assigned_timetable_file_id
      FROM timetable_files tf
      JOIN faculty f ON tf.uploaded_by = f.id
      WHERE tf.is_active = TRUE
    `;
    const baseFilter = facultyId ? ` AND tf.uploaded_by = ?` : '';
    const baseParams: any[] = facultyId ? [facultyId] : [];
    const searchPlan = buildFullTextSearch(query);

    let sql: string;
    let params: any[];

    if (searchPlan?.mode === 'fulltext') {
      sql = `
        (
          ${selectClause}${baseFilter}
          AND MATCH(tf.title, tf.description) AGAINST(? IN BOOLEAN MODE)
        )
        UNION
        (
          ${selectClause}${baseFilter}
          AND f.name LIKE ?
        )
        ORDER BY created_at DESC LIMIT ${pageSizeNum} OFFSET ${offset}
      `;
      params = [
        ...baseParams,
        searchPlan.booleanQuery,
        ...baseParams,
        searchPlan.likePattern
      ];
    } else if (searchPlan?.mode === 'like') {
      sql = `
        ${selectClause}${baseFilter}
        AND (tf.title LIKE ? OR tf.description LIKE ? OR f.name LIKE ?)
        ORDER BY tf.created_at DESC LIMIT ${pageSizeNum} OFFSET ${offset}
      `;
      params = [
        ...baseParams,
        searchPlan.likePattern,
        searchPlan.likePattern,
        searchPlan.likePattern
      ];
    } else {
      sql = `
        ${selectClause}${baseFilter}
        ORDER BY tf.created_at DESC LIMIT ${pageSizeNum} OFFSET ${offset}
      `;
      params = [...baseParams];
    }

    const [files] = await pool.execute<RowDataPacket[]>(sql, params);

    res.json({ files, page: Number(page), pageSize: Number(pageSize) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const assignTimetable = async (req: AuthRequest, res: Response) => {
  try {
    const adminId = req.user!.id;
    const { facultyId, fileId } = req.body;

    if (!facultyId || !fileId) {
      return res.status(400).json({ error: 'Faculty ID and File ID are required' });
    }

    const [files] = await pool.execute<RowDataPacket[]>(
      'SELECT * FROM timetable_files WHERE id = ?',
      [fileId]
    );

    if (files.length === 0) {
      return res.status(404).json({ error: 'Timetable file not found' });
    }

    await pool.execute(
      'UPDATE faculty SET assigned_timetable_file_id = ? WHERE id = ?',
      [fileId, facultyId]
    );

    await pool.execute(
      `INSERT INTO timetable_access_logs (file_id, action, performed_by, ip_address, user_agent, note) 
       VALUES (?, 'ASSIGN', ?, ?, ?, ?)`,
      [fileId, adminId, req.ip, req.get('user-agent'), `Assigned to faculty ID ${facultyId}`]
    );

    await pool.execute(
      `INSERT INTO admin_logs (admin_id, action_type, resource_type, resource_id, payload) 
       VALUES (?, 'ASSIGN_TIMETABLE', 'timetable_files', ?, ?)`,
      [adminId, fileId, JSON.stringify({ facultyId, fileId })]
    );

    res.json({ message: 'Timetable assigned successfully' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const unassignTimetable = async (req: AuthRequest, res: Response) => {
  try {
    const adminId = req.user!.id;
    const { facultyId } = req.body;

    if (!facultyId) {
      return res.status(400).json({ error: 'Faculty ID is required' });
    }

    const [faculty] = await pool.execute<RowDataPacket[]>(
      'SELECT assigned_timetable_file_id FROM faculty WHERE id = ?',
      [facultyId]
    );

    if (faculty.length === 0) {
      return res.status(404).json({ error: 'Faculty not found' });
    }

    const fileId = faculty[0].assigned_timetable_file_id;

    await pool.execute(
      'UPDATE faculty SET assigned_timetable_file_id = NULL WHERE id = ?',
      [facultyId]
    );

    if (fileId) {
      await pool.execute(
        `INSERT INTO timetable_access_logs (file_id, action, performed_by, ip_address, user_agent, note) 
         VALUES (?, 'UNASSIGN', ?, ?, ?, ?)`,
        [fileId, adminId, req.ip, req.get('user-agent'), `Unassigned from faculty ID ${facultyId}`]
      );
    }

    res.json({ message: 'Timetable unassigned successfully' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const deleteTimetableFile = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const userId = req.user!.id;
    const userRole = req.user!.role;

    const [files] = await pool.execute<RowDataPacket[]>(
      'SELECT * FROM timetable_files WHERE id = ?',
      [id]
    );

    if (files.length === 0) {
      return res.status(404).json({ error: 'File not found' });
    }

    const file = files[0];
    const isOwner = file.uploaded_by === userId;
    const isAdmin = userRole === 'ADMIN' || userRole === 'SUPER_ADMIN';

    if (!isOwner && !isAdmin) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const year = file.year || new Date(file.created_at).getFullYear();
    const filePath = resolveContainedPath(
      UPLOAD_BASE,
      file.uploaded_by.toString(),
      year.toString(),
      file.stored_filename
    );

    await pool.execute(
      `INSERT INTO timetable_access_logs (file_id, action, performed_by, ip_address, user_agent) 
       VALUES (?, 'DELETE', ?, ?, ?)`,
      [id, userId, req.ip, req.get('user-agent')]
    );

    await pool.execute(
      'UPDATE faculty SET assigned_timetable_file_id = NULL WHERE assigned_timetable_file_id = ?',
      [id]
    );

    await pool.execute(
      'DELETE FROM timetable_files WHERE id = ?',
      [id]
    );

    await unlinkIfExists(filePath);

    res.json({ message: 'Timetable file deleted successfully' });
  } catch (error: any) {
    if (error instanceof PathContainmentError) {
      return res.status(400).json({ error: 'Invalid file path' });
    }
    res.status(500).json({ error: error.message });
  }
};

export const getAssignedTimetable = async (req: AuthRequest, res: Response) => {
  try {
    const facultyId = req.user!.id;

    const [faculty] = await pool.execute<RowDataPacket[]>(
      `SELECT f.assigned_timetable_file_id, tf.title, tf.description, tf.original_filename, 
              tf.file_size_kb, tf.mime_type, tf.year, tf.semester, tf.created_at
       FROM faculty f
       LEFT JOIN timetable_files tf ON f.assigned_timetable_file_id = tf.id
       WHERE f.id = ?`,
      [facultyId]
    );

    if (faculty.length === 0 || !faculty[0].assigned_timetable_file_id) {
      return res.json({ assigned: false, file: null });
    }

    res.json({ assigned: true, file: faculty[0] });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};
