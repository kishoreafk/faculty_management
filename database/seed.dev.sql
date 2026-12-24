-- ============================================
-- LOCAL DEVELOPMENT TEST FIXTURES ONLY
-- ============================================
-- WARNING: DO NOT import this file in staging or production environments!
-- These sample accounts use publicly known development passwords and are
-- strictly intended for local developer testing.
--
-- For production or shared environments, provision the initial SUPER_ADMIN
-- account using the environment-driven bootstrap script:
--   cd backend && npm run bootstrap:admin
-- ============================================

-- Sample local dev faculty user (requires password reset on first login)
-- Local development password: admin123 (forced reset on first login)
INSERT INTO faculty (
  employee_id,
  name,
  email,
  password_hash,
  role_id,
  faculty_type_id,
  department,
  designation,
  doj,
  gender,
  approved,
  active,
  force_password_reset
)
VALUES (
  'FAC001',
  'John Doe',
  'john.doe@university.edu',
  '$2b$10$rxyMGPHm/WQ8x5g9ik2OxeXaQc/sLWMISp3sCykC2jRl0LUKmapEG',
  4,
  1,
  'Computer Science',
  'Assistant Professor',
  '2023-01-15',
  'MALE',
  TRUE,
  TRUE,
  TRUE
);
