-- Email verification, display names, user roles, and indexes.
-- Run once in the Neon SQL Editor (production branch) BEFORE deploying the matching code.
BEGIN;

ALTER TABLE users
  ADD COLUMN display_name TEXT,
  ADD COLUMN is_owner BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN is_sitter BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN email_verified_at TIMESTAMPTZ,
  ADD COLUMN verify_token_hash TEXT,
  ADD COLUMN verify_expires_at TIMESTAMPTZ,
  ADD COLUMN verify_sent_at TIMESTAMPTZ;

-- Accounts created before this change are treated as verified so nobody is locked out.
UPDATE users SET
  display_name = initcap(left(split_part(email, '@', 1), 40)),
  email_verified_at = now(),
  is_owner = EXISTS (SELECT 1 FROM dog_members m WHERE m.user_id = users.id AND m.role = 'owner'),
  is_sitter = EXISTS (SELECT 1 FROM dog_members m WHERE m.user_id = users.id AND m.role = 'sitter');
UPDATE users SET is_owner = true WHERE NOT is_owner AND NOT is_sitter;

ALTER TABLE users ALTER COLUMN display_name SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS users_verify_token_idx ON users (verify_token_hash) WHERE verify_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS dog_members_user_idx ON dog_members (user_id);
CREATE INDEX IF NOT EXISTS medications_dog_idx ON medications (dog_id);
CREATE INDEX IF NOT EXISTS med_logs_med_idx ON med_logs (medication_id, logged_at DESC);
CREATE INDEX IF NOT EXISTS invites_dog_idx ON invites (dog_id);

COMMIT;
