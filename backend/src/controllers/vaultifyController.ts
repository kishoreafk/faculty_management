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
  computeFileSha256,
  fileExists,
  streamFileToResponse,
  unlinkIfExists,
} from '../utils/fileUtils.js';
import {
  PathContainmentError,
  resolveContainedPath,
} from '../utils/pathSafety.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const UPLOAD_BASE = path.join(__dirname, '../../uploads/vaultify');

export const uploadFile = async (req: AuthRequest, res: Response) => {
  const file = req.file;
  let finalPath: string | null = null;
  let dbInserted = false;

  try {
    const facultyId = req.user!.id;
    const { title, description, category_id, visibility = 'PRIVATE' } = req.body;

    if (!file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const validated = await validateUploadedFile(file);

    const year = new Date().getFullYear();
    const uuid = crypto.randomUUID();
    const storedFilename = `${uuid}_v1${validated.extension}`;
    
    const facultyDir = resolveContainedPath(
      UPLOAD_BASE,
      facultyId.toString(),
      year.toString()
    );
    finalPath = resolveContainedPath(facultyDir, storedFilename);
    await fs.promises.mkdir(facultyDir, { recursive: true });
    await fs.promises.rename(file.path, finalPath);

    const [checksum, verifiedMimeType] = await Promise.all([
      computeFileSha256(finalPath),
      resolveUploadedMimeType(finalPath, file.mimetype),
    ]);
    const fileSizeKb = Math.round(file.size / 1024);

    const [result] = await pool.execute<ResultSetHeader>(
      `INSERT INTO vault_files (faculty_id, category_id, title, description, filename, original_filename, 
       file_size_kb, mime_type, checksum, visibility) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [facultyId, category_id || null, title, description || null, storedFilename, 
       file.originalname, fileSizeKb, validated.mimeType, checksum, visibility]
    );
    dbInserted = true;

    await pool.execute(
      `INSERT INTO vault_access_logs (file_id, action, performed_by, ip_address, user_agent) 
       VALUES (?, 'UPLOAD', ?, ?, ?)`,
      [result.insertId, facultyId, req.ip, req.get('user-agent')]
    );

    res.json({ 
      fileId: result.insertId, 
      title, 
      version: 1,
      message: 'File uploaded successfully' 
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

export const getMyFiles = async (req: AuthRequest, res: Response) => {
  try {
    const facultyId = req.user!.id;
    const { query, category, page = 1, pageSize = 20, visibility } = req.query;
    const pageNum = parseInt(page as string) || 1;
    const pageSizeNum = parseInt(pageSize as string) || 20;
    const offset = (pageNum - 1) * pageSizeNum;

    let sql = `
      SELECT vf.id, vf.title, vf.description, vf.original_filename, vf.file_size_kb, 
             vf.mime_type, vf.uploaded_at, vf.visibility, vf.version, vf.is_latest,
             vc.name as category_name
      FROM vault_files vf
      LEFT JOIN vault_categories vc ON vf.category_id = vc.id
      WHERE vf.faculty_id = ? AND vf.archived = FALSE
    `;
    const params: any[] = [facultyId];

    const searchPlan = buildFullTextSearch(query);
    if (searchPlan) {
      if (searchPlan.mode === 'fulltext') {
        sql += ` AND MATCH(vf.title, vf.description) AGAINST(? IN BOOLEAN MODE)`;
        params.push(searchPlan.booleanQuery);
      } else {
        sql += ` AND (vf.title LIKE ? OR vf.description LIKE ?)`;
        params.push(searchPlan.likePattern, searchPlan.likePattern);
      }
    }
    if (category) {
      sql += ` AND vf.category_id = ?`;
      params.push(parseInt(category as string));
    }
    if (visibility) {
      sql += ` AND vf.visibility = ?`;
      params.push(visibility);
    }

    sql += ` ORDER BY vf.uploaded_at DESC LIMIT ${pageSizeNum} OFFSET ${offset}`;

    const [[files], [countResult]] = await Promise.all([
      pool.execute<RowDataPacket[]>(sql, [...params]),
      pool.execute<RowDataPacket[]>(
        `SELECT COUNT(*) as total FROM vault_files WHERE faculty_id = ? AND archived = FALSE`,
        [facultyId]
      )
    ]);

    res.json({ 
      files, 
      total: countResult[0].total,
      page: pageNum,
      pageSize: pageSizeNum
    });
  } catch (error: any) {
    console.error('Vaultify getMyFiles error:', error);
    res.status(500).json({ error: error.message });
  }
};

export const downloadFile = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const userId = req.user!.id;
    const userRole = req.user!.role;

    const [files] = await pool.execute<RowDataPacket[]>(
      `SELECT vf.*, f.department, uf.department as user_department
       FROM vault_files vf 
       JOIN faculty f ON vf.faculty_id = f.id 
       JOIN faculty uf ON uf.id = ?
       WHERE vf.id = ?`,
      [userId, id]
    );

    if (files.length === 0) {
      return res.status(404).json({ error: 'File not found' });
    }

    const file = files[0];

    const isOwner = file.faculty_id === userId;
    const isAdmin = userRole === 'ADMIN' || userRole === 'SUPER_ADMIN';
    const isPublic = file.visibility === 'PUBLIC';
    const isDepartment = file.visibility === 'DEPARTMENT' && file.department === file.user_department;

    if (!isOwner && !isAdmin && !isPublic && !isDepartment) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const year = new Date(file.uploaded_at).getFullYear();
    const filePath = resolveContainedPath(
      UPLOAD_BASE,
      file.faculty_id.toString(),
      year.toString(),
      file.filename
    );

    if (!(await fileExists(filePath))) {
      return res.status(404).json({ error: 'File not found on disk' });
    }

    const downloadMimeType = await resolveDownloadMimeType(filePath, file.mime_type);

    await pool.execute(
      `INSERT INTO vault_access_logs (file_id, action, performed_by, ip_address, user_agent) 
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

export const previewFile = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;
    const userRole = req.user?.role;

    if (!userId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const [files] = await pool.execute<RowDataPacket[]>(
      `SELECT vf.*, f.department, uf.department as user_department
       FROM vault_files vf 
       JOIN faculty f ON vf.faculty_id = f.id 
       JOIN faculty uf ON uf.id = ?
       WHERE vf.id = ?`,
      [userId, id]
    );

    if (files.length === 0) {
      return res.status(404).json({ error: 'File not found' });
    }

    const file = files[0];

    const isOwner = file.faculty_id === userId;
    const isAdmin = userRole === 'ADMIN' || userRole === 'SUPER_ADMIN';
    const isPublic = file.visibility === 'PUBLIC';
    const isDepartment = file.visibility === 'DEPARTMENT' && file.department === file.user_department;

    console.log('Preview access check:', { fileId: id, userId, isOwner, isAdmin, isPublic, isDepartment, visibility: file.visibility, fileDept: file.department, userDept: file.user_department });

    if (!isOwner && !isAdmin && !isPublic && !isDepartment) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const year = new Date(file.uploaded_at).getFullYear();
    const filePath = resolveContainedPath(
      UPLOAD_BASE,
      file.faculty_id.toString(),
      year.toString(),
      file.filename
    );

    if (!(await fileExists(filePath))) {
      return res.status(404).json({ error: 'File not found on disk' });
    }

    const verifiedMimeType = await resolvePreviewMimeType(filePath, file.mime_type);
    if (!verifiedMimeType) {
      return res.status(415).json({ error: 'Preview not available for this file type' });
    }

    if (userId) {
      await pool.execute(
        `INSERT INTO vault_access_logs (file_id, action, performed_by, ip_address, user_agent) 
         VALUES (?, 'VIEW', ?, ?, ?)`,
        [id, userId, req.ip, req.get('user-agent')]
      );
    }

    applyPreviewHeaders(res, verifiedMimeType, file.original_filename);
    
    streamFileToResponse(filePath, res);
  } catch (error: any) {
    if (error instanceof PathContainmentError) {
      return res.status(400).json({ error: 'Invalid file path' });
    }
    res.status(500).json({ error: error.message });
  }
};

export const getCategories = async (req: AuthRequest, res: Response) => {
  try {
    const [categories] = await pool.execute<RowDataPacket[]>(
      'SELECT * FROM vault_categories ORDER BY name'
    );
    res.json(categories);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const deleteFile = async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const userId = req.user!.id;
    const userRole = req.user!.role;

    const [files] = await pool.execute<RowDataPacket[]>(
      'SELECT * FROM vault_files WHERE id = ?',
      [id]
    );

    if (files.length === 0) {
      return res.status(404).json({ error: 'File not found' });
    }

    const file = files[0];
    const isOwner = file.faculty_id === userId;
    const isAdmin = userRole === 'ADMIN' || userRole === 'SUPER_ADMIN';

    if (!isOwner && !isAdmin) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const year = new Date(file.uploaded_at).getFullYear();
    const filePath = resolveContainedPath(
      UPLOAD_BASE,
      file.faculty_id.toString(),
      year.toString(),
      file.filename
    );

    await pool.execute(
      `INSERT INTO vault_access_logs (file_id, action, performed_by, ip_address, user_agent) 
       VALUES (?, 'DELETE', ?, ?, ?)`,
      [id, userId, req.ip, req.get('user-agent')]
    );

    await pool.execute(
      'DELETE FROM vault_files WHERE id = ?',
      [id]
    );

    await unlinkIfExists(filePath);

    res.json({ message: 'File deleted successfully' });
  } catch (error: any) {
    if (error instanceof PathContainmentError) {
      return res.status(400).json({ error: 'Invalid file path' });
    }
    res.status(500).json({ error: error.message });
  }
};

export const adminGetAllFiles = async (req: AuthRequest, res: Response) => {
  try {
    const { facultyId, query, page = 1, pageSize = 20 } = req.query;
    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const pageSizeNum = Math.max(1, parseInt(pageSize as string, 10) || 20);
    const offset = (pageNum - 1) * pageSizeNum;

    const selectClause = `
      SELECT vf.id, vf.title, vf.description, vf.original_filename, vf.file_size_kb, 
             vf.mime_type, vf.uploaded_at, vf.visibility, vf.version,
             f.name as faculty_name, f.department, vc.name as category_name
      FROM vault_files vf
      JOIN faculty f ON vf.faculty_id = f.id
      LEFT JOIN vault_categories vc ON vf.category_id = vc.id
      WHERE vf.archived = FALSE
    `;
    const baseFilter = facultyId ? ` AND vf.faculty_id = ?` : '';
    const baseParams: any[] = facultyId ? [facultyId] : [];
    const searchPlan = buildFullTextSearch(query);

    let sql: string;
    let params: any[];

    if (searchPlan?.mode === 'fulltext') {
      sql = `
        (
          ${selectClause}${baseFilter}
          AND MATCH(vf.title, vf.description) AGAINST(? IN BOOLEAN MODE)
        )
        UNION
        (
          ${selectClause}${baseFilter}
          AND f.name LIKE ?
        )
        ORDER BY uploaded_at DESC LIMIT ${pageSizeNum} OFFSET ${offset}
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
        AND (vf.title LIKE ? OR vf.description LIKE ? OR f.name LIKE ?)
        ORDER BY vf.uploaded_at DESC LIMIT ${pageSizeNum} OFFSET ${offset}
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
        ORDER BY vf.uploaded_at DESC LIMIT ${pageSizeNum} OFFSET ${offset}
      `;
      params = [...baseParams];
    }

    const [files] = await pool.execute<RowDataPacket[]>(sql, params);

    res.json({ files, page: Number(page), pageSize: Number(pageSize) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};
