-- ============================================
-- MIGRATION 001: ADD COMPOSITE B-TREE INDEXES
-- Idempotent migration for existing MySQL deployments
-- ============================================

DELIMITER //

DROP PROCEDURE IF EXISTS sp_migration_add_index_if_missing //
CREATE PROCEDURE sp_migration_add_index_if_missing(
  IN p_table_name VARCHAR(64),
  IN p_index_name VARCHAR(64),
  IN p_index_columns VARCHAR(255)
)
BEGIN
  DECLARE v_index_exists INT DEFAULT 0;

  SELECT COUNT(*) INTO v_index_exists
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = p_table_name
    AND INDEX_NAME = p_index_name;

  IF v_index_exists = 0 THEN
    SET @ddl = CONCAT(
      'ALTER TABLE `', p_table_name, '` ADD INDEX `', p_index_name, '` (', p_index_columns, ')'
    );
    PREPARE stmt FROM @ddl;
    EXECUTE stmt;
    DEALLOCATE PREPARE stmt;
  END IF;
END //

DROP PROCEDURE IF EXISTS sp_migration_drop_index_if_exists //
CREATE PROCEDURE sp_migration_drop_index_if_exists(
  IN p_table_name VARCHAR(64),
  IN p_index_name VARCHAR(64)
)
BEGIN
  DECLARE v_index_exists INT DEFAULT 0;

  SELECT COUNT(*) INTO v_index_exists
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = p_table_name
    AND INDEX_NAME = p_index_name;

  IF v_index_exists > 0 THEN
    SET @ddl = CONCAT(
      'ALTER TABLE `', p_table_name, '` DROP INDEX `', p_index_name, '`'
    );
    PREPARE stmt FROM @ddl;
    EXECUTE stmt;
    DEALLOCATE PREPARE stmt;
  END IF;
END //

DELIMITER ;

-- 1. Add composite B-tree indexes (must be added before dropping redundant FK-backing single-column indexes)

-- faculty
CALL sp_migration_add_index_if_missing('faculty', 'idx_approved_active_created', 'approved, active, created_at');
CALL sp_migration_add_index_if_missing('faculty', 'idx_deleted_active_approved_name', 'deleted, active, approved, name');

-- leave_balances
CALL sp_migration_add_index_if_missing('leave_balances', 'idx_year_faculty', 'year, faculty_id');

-- leave_applications
CALL sp_migration_add_index_if_missing('leave_applications', 'idx_faculty_status_created', 'faculty_id, status, created_at');
CALL sp_migration_add_index_if_missing('leave_applications', 'idx_status_created', 'status, created_at');

-- timetable_files
CALL sp_migration_add_index_if_missing('timetable_files', 'idx_uploaded_active_created', 'uploaded_by, is_active, created_at');
CALL sp_migration_add_index_if_missing('timetable_files', 'idx_active_created', 'is_active, created_at');

-- vault_files
CALL sp_migration_add_index_if_missing('vault_files', 'idx_faculty_archived_uploaded', 'faculty_id, archived, uploaded_at');
CALL sp_migration_add_index_if_missing('vault_files', 'idx_archived_uploaded', 'archived, uploaded_at');

-- product_requests
CALL sp_migration_add_index_if_missing('product_requests', 'idx_faculty_status_created', 'faculty_id, status, created_at');
CALL sp_migration_add_index_if_missing('product_requests', 'idx_status_created', 'status, created_at');

-- 2. Drop redundant single-column indexes whose leading column is covered by the new composite indexes
CALL sp_migration_drop_index_if_exists('faculty', 'idx_deleted');
CALL sp_migration_drop_index_if_exists('leave_applications', 'idx_status');
CALL sp_migration_drop_index_if_exists('timetable_files', 'uploaded_by');
CALL sp_migration_drop_index_if_exists('vault_files', 'faculty_id');
CALL sp_migration_drop_index_if_exists('product_requests', 'idx_status');
CALL sp_migration_drop_index_if_exists('product_requests', 'idx_faculty');

-- 3. Clean up helper procedures
DROP PROCEDURE IF EXISTS sp_migration_add_index_if_missing;
DROP PROCEDURE IF EXISTS sp_migration_drop_index_if_exists;
