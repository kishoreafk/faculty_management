import { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import jwt, { SignOptions } from 'jsonwebtoken';
import { pool } from '../config/database.js';
import { AuthRequest, invalidateAuthStatusCache } from '../middleware/auth.js';
import { validatePasswordStrength } from '../utils/passwordPolicy.js';

export const register = async (req: Request, res: Response) => {
  try {
    const { employee_id, name, email, password, faculty_type_id, department, designation, doj } = req.body;
    
    const [existing]: any = await pool.execute(`SELECT id FROM faculty WHERE email = ?`, [email]);
    if (existing.length > 0) {
      return res.status(400).json({ error: 'Email already registered' });
    }
    
    const hashedPassword = await bcrypt.hash(password, 10);
    
    await pool.execute(
      `INSERT INTO faculty (employee_id, name, email, password_hash, role_id, faculty_type_id, department, designation, doj, approved) 
       VALUES (?, ?, ?, ?, 4, ?, ?, ?, ?, FALSE)`,
      [employee_id, name, email, hashedPassword, faculty_type_id, department, designation, doj]
    );
    
    res.status(201).json({ message: 'Registration submitted. Awaiting admin approval.' });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
};

export const login = async (req: Request, res: Response) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }
    
    const [rows]: any = await pool.execute(
      `SELECT f.*, r.name as role_name FROM faculty f 
       JOIN roles r ON f.role_id = r.id 
       WHERE f.email = ? AND f.active = TRUE AND f.deleted = FALSE`,
      [email]
    );
    
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Invalid credentials or account deactivated' });
    }
    
    const user = rows[0];
    
    if (!user.approved) {
      return res.status(403).json({ error: 'Account pending approval' });
    }
    
    const validPassword = await bcrypt.compare(password, user.password_hash);
    if (!validPassword) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const tokenVersion = Number(user.token_version ?? 1);

    if (Boolean(user.force_password_reset)) {
      const passwordResetToken = jwt.sign(
        {
          id: user.id,
          email: user.email,
          role: user.role_name,
          tokenVersion,
          purpose: 'password_reset',
          forcePasswordReset: true
        },
        (process.env.JWT_SECRET || 'default-secret') as string,
        { expiresIn: '15m' } as SignOptions
      );

      return res.status(403).json({
        error: 'Password reset required before accessing the system',
        code: 'PASSWORD_RESET_REQUIRED',
        forcePasswordReset: true,
        passwordResetToken
      });
    }

    const accessToken = jwt.sign(
      { id: user.id, email: user.email, role: user.role_name, tokenVersion },
      (process.env.JWT_SECRET || 'default-secret') as string,
      { expiresIn: process.env.JWT_EXPIRES_IN || '1h' } as any
    );
    
    const refreshToken = jwt.sign(
      { id: user.id },
      (process.env.JWT_REFRESH_SECRET || 'default-refresh-secret') as string,
      { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d' } as any
    );
    
    await pool.execute(
      `INSERT INTO auth_tokens (faculty_id, refresh_token, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 7 DAY))`,
      [user.id, refreshToken]
    );
    
    await pool.execute(`UPDATE faculty SET last_login = NOW() WHERE id = ?`, [user.id]);
    
    res.json({
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role_name,
        department: user.department
      }
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const changePassword = async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user?.id) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { currentPassword, newPassword } = req.body;

    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current password and new password are required' });
    }

    if (currentPassword === newPassword) {
      return res.status(400).json({ error: 'New password must be different from current password' });
    }

    const strength = validatePasswordStrength(newPassword);
    if (!strength.valid) {
      return res.status(400).json({
        error: 'New password does not meet minimum strength requirements',
        details: strength.errors
      });
    }

    const [rows]: any = await pool.execute(
      `SELECT id, password_hash FROM faculty WHERE id = ? AND active = TRUE AND deleted = FALSE AND approved = TRUE`,
      [req.user.id]
    );

    if (rows.length === 0) {
      return res.status(401).json({ error: 'Account deactivated or removed' });
    }

    const validCurrentPassword = await bcrypt.compare(currentPassword, rows[0].password_hash);
    if (!validCurrentPassword) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    await pool.execute(
      `UPDATE faculty SET password_hash = ?, force_password_reset = FALSE WHERE id = ?`,
      [hashedPassword, req.user.id]
    );

    await pool.execute(
      `UPDATE auth_tokens SET revoked = TRUE, revoked_at = NOW() WHERE faculty_id = ?`,
      [req.user.id]
    );

    invalidateAuthStatusCache(req.user.id);

    res.json({ message: 'Password updated successfully. Please log in with your new password.' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const getProfile = async (req: AuthRequest, res: Response) => {
  try {
    const [rows]: any = await pool.execute(
      `SELECT f.*, r.name as role_name, ft.name as faculty_type 
       FROM faculty f 
       JOIN roles r ON f.role_id = r.id 
       JOIN faculty_types ft ON f.faculty_type_id = ft.id 
       WHERE f.id = ? AND f.active = TRUE AND f.deleted = FALSE`,
      [req.user!.id]
    );
    
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Account deactivated or removed' });
    }
    
    const user = rows[0];
    delete user.password_hash;
    
    res.json(user);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const getFacultyTypes = async (req: Request, res: Response) => {
  try {
    const [rows] = await pool.execute(`SELECT * FROM faculty_types WHERE active = TRUE`);
    res.json(rows);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};
