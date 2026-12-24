-- ============================================
-- MIGRATION 002: ADD FACULTY TOKEN VERSION
-- Idempotent migration for existing MySQL deployments
-- ============================================

DELIMITER //

DROP PROCEDURE IF EXISTS sp_migration_add_column_if_missing //
CREATE PROCEDURE sp_migration_add_column_if_missing(
  IN p_table_name VARCHAR(64),
  IN p_column_name VARCHAR(64),
  IN p_column_definition VARCHAR(255)
)
BEGIN
  DECLARE v_column_exists INT DEFAULT 0;

  SELECT COUNT(*) INTO v_column_exists
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = p_table_name
    AND COLUMN_NAME = p_column_name;

  IF v_column_exists = 0 THEN
    SET @ddl = CONCAT(
      'ALTER TABLE `', p_table_name, '` ADD COLUMN `', p_column_name, '` ', p_column_definition
    );
    PREPARE stmt FROM @ddl;
    EXECUTE stmt;
    DEALLOCATE PREPARE stmt;
  END IF;
END //

DELIMITER ;

CALL sp_migration_add_column_if_missing(
  'faculty',
  'token_version',
  'INT NOT NULL DEFAULT 1 AFTER `force_password_reset`'
);

DROP PROCEDURE IF EXISTS sp_migration_add_column_if_missing;
