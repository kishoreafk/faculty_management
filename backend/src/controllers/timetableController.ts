import { Response } from 'express';
import { pool } from '../config/database.js';
import { AuthRequest } from '../middleware/auth.js';
import { formatRowTimes } from '../utils/timeFormat.js';

const ALLOWED_TIMETABLE_ROLES = new Set(['ADMIN', 'SUPER_ADMIN']);
const VALID_DAYS_OF_WEEK = new Set(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']);
const VALID_MODES = new Set(['OFFLINE', 'ONLINE']);
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

const parsePositiveInt = (value: unknown): number | null => {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^[1-9]\d*$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
    }
  }
  return null;
};

const parseTimeToSeconds = (value: unknown): number | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const match = TIME_PATTERN.exec(value.trim());
  if (!match) {
    return null;
  }
  const hours = Number.parseInt(match[1], 10);
  const minutes = Number.parseInt(match[2], 10);
  const seconds = match[3] ? Number.parseInt(match[3], 10) : 0;
  return hours * 3600 + minutes * 60 + seconds;
};

export const createTimetableEntry = async (req: AuthRequest, res: Response) => {
  if (!req.user || !ALLOWED_TIMETABLE_ROLES.has(req.user.role)) {
    return res.status(403).json({ error: 'Access denied' });
  }

  const body = req.body ?? {};
  const courseId = parsePositiveInt(body.course_id);
  const facultyId = parsePositiveInt(body.faculty_id);
  const dayOfWeek = typeof body.day_of_week === 'string' ? body.day_of_week.trim() : '';
  const startTime = typeof body.start_time === 'string' ? body.start_time.trim() : '';
  const endTime = typeof body.end_time === 'string' ? body.end_time.trim() : '';
  const startSeconds = parseTimeToSeconds(startTime);
  const endSeconds = parseTimeToSeconds(endTime);

  if (courseId === null) {
    return res.status(400).json({ error: 'Valid course_id is required' });
  }
  if (facultyId === null) {
    return res.status(400).json({ error: 'Valid faculty_id is required' });
  }
  if (!VALID_DAYS_OF_WEEK.has(dayOfWeek)) {
    return res.status(400).json({ error: 'Valid day_of_week (MON-SAT) is required' });
  }
  if (startSeconds === null || endSeconds === null) {
    return res.status(400).json({ error: 'Valid start_time and end_time (HH:MM or HH:MM:SS) are required' });
  }
  if (endSeconds <= startSeconds) {
    return res.status(400).json({ error: 'end_time must be after start_time' });
  }

  let roomNo: string | null = null;
  if (body.room_no !== undefined && body.room_no !== null) {
    if (typeof body.room_no !== 'string' || body.room_no.trim().length > 50) {
      return res.status(400).json({ error: 'room_no must be a string of at most 50 characters' });
    }
    roomNo = body.room_no.trim() || null;
  }

  let mode = 'OFFLINE';
  if (body.mode !== undefined && body.mode !== null) {
    if (typeof body.mode !== 'string' || !VALID_MODES.has(body.mode.trim())) {
      return res.status(400).json({ error: 'mode must be OFFLINE or ONLINE' });
    }
    mode = body.mode.trim();
  }

  const connection = await pool.getConnection();
  
  try {
    await connection.beginTransaction();
    
    const [result] = await connection.execute(
      `INSERT INTO timetable (course_id, faculty_id, day_of_week, start_time, end_time, room_no, mode, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [courseId, facultyId, dayOfWeek, startTime, endTime, roomNo, mode, req.user.id]
    );
    
    const ttId = (result as any).insertId;
    
    await connection.execute(
      `INSERT INTO admin_logs (admin_id, action_type, resource_type, resource_id, payload)
       VALUES (?, 'TIMETABLE_ASSIGN', 'timetable', ?, ?)`,
      [
        req.user.id,
        ttId,
        JSON.stringify({
          course_id: courseId,
          faculty_id: facultyId,
          day_of_week: dayOfWeek,
          start_time: startTime,
          end_time: endTime,
          room_no: roomNo,
          mode
        })
      ]
    );
    
    await connection.commit();
    res.status(201).json({ message: 'Timetable entry created', id: ttId });
  } catch (error: any) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const getMyTimetable = async (req: AuthRequest, res: Response) => {
  try {
    const [rows] = await pool.execute(
      `SELECT t.*, c.code as course_code, c.title as course_title,
              fn_format_time_12hr(t.start_time) as start_time_formatted,
              fn_format_time_12hr(t.end_time) as end_time_formatted
       FROM timetable t
       LEFT JOIN courses c ON t.course_id = c.id
       WHERE t.faculty_id = ?
       ORDER BY FIELD(t.day_of_week, 'MON','TUE','WED','THU','FRI','SAT'), t.start_time`,
      [req.user!.id]
    );
    res.json(rows);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const updateTimetableEntry = async (req: AuthRequest, res: Response) => {
  const connection = await pool.getConnection();
  
  try {
    const { id } = req.params;
    const { course_id, faculty_id, day_of_week, start_time, end_time, room_no, mode } = req.body;
    
    await connection.beginTransaction();
    
    const [[old]] = await connection.execute(`SELECT * FROM timetable WHERE id = ?`, [id]) as any;
    
    await connection.execute(
      `UPDATE timetable SET course_id = ?, faculty_id = ?, day_of_week = ?, start_time = ?, end_time = ?, room_no = ?, mode = ?
       WHERE id = ?`,
      [course_id, faculty_id, day_of_week, start_time, end_time, room_no, mode, id]
    );
    
    await connection.execute(
      `INSERT INTO admin_logs (admin_id, action_type, resource_type, resource_id, payload)
       VALUES (?, 'TIMETABLE_EDIT', 'timetable', ?, ?)`,
      [req.user!.id, id, JSON.stringify({ before: old, after: req.body })]
    );
    
    await connection.commit();
    res.json({ message: 'Timetable updated' });
  } catch (error: any) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};

export const deleteTimetableEntry = async (req: AuthRequest, res: Response) => {
  const connection = await pool.getConnection();
  
  try {
    const { id } = req.params;
    
    await connection.beginTransaction();
    
    const [[entry]] = await connection.execute(`SELECT * FROM timetable WHERE id = ?`, [id]) as any;
    
    await connection.execute(`DELETE FROM timetable WHERE id = ?`, [id]);
    
    await connection.execute(
      `INSERT INTO admin_logs (admin_id, action_type, resource_type, resource_id, payload)
       VALUES (?, 'TIMETABLE_DELETE', 'timetable', ?, ?)`,
      [req.user!.id, id, JSON.stringify({ deleted: entry })]
    );
    
    await connection.commit();
    res.json({ message: 'Timetable entry deleted' });
  } catch (error: any) {
    await connection.rollback();
    res.status(500).json({ error: error.message });
  } finally {
    connection.release();
  }
};
