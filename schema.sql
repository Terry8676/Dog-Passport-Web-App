-- Dog Care Passport: full schema for a NEW database.
-- An existing database is upgraded with the files in migrations/ instead.

CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  is_owner BOOLEAN NOT NULL DEFAULT false,
  is_sitter BOOLEAN NOT NULL DEFAULT false,
  email_verified_at TIMESTAMPTZ,
  verify_token_hash TEXT,
  verify_expires_at TIMESTAMPTZ,
  verify_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE UNIQUE INDEX users_verify_token_idx ON users (verify_token_hash) WHERE verify_token_hash IS NOT NULL;

CREATE TABLE dogs (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  owner_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE dog_members (
  dog_id INT NOT NULL REFERENCES dogs(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'sitter')),
  joined_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (dog_id, user_id)
);
CREATE INDEX dog_members_user_idx ON dog_members (user_id);

CREATE TABLE medications (
  id SERIAL PRIMARY KEY,
  dog_id INT REFERENCES dogs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  dose TEXT,
  schedule TEXT,
  pills_per_dose INT NOT NULL DEFAULT 1,
  pills_total INT,
  pills_remaining INT,
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX medications_dog_idx ON medications (dog_id);

CREATE TABLE med_logs (
  id SERIAL PRIMARY KEY,
  medication_id INT NOT NULL REFERENCES medications(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('given', 'skipped', 'unable')),
  note TEXT,
  logged_by INT REFERENCES users(id) ON DELETE SET NULL,
  pills_used INT NOT NULL DEFAULT 0,
  logged_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX med_logs_med_idx ON med_logs (medication_id, logged_at DESC);

CREATE TABLE invites (
  code TEXT PRIMARY KEY,
  dog_id INT NOT NULL REFERENCES dogs(id) ON DELETE CASCADE,
  created_by INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  used_by INT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX invites_dog_idx ON invites (dog_id);

CREATE TABLE feedback (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('bug', 'idea', 'praise', 'other')),
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX feedback_created_idx ON feedback (created_at DESC);

-- Phones and browsers that asked to get notifications (one row per device).
CREATE TABLE push_subscriptions (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX push_subscriptions_user_idx ON push_subscriptions (user_id);
