-- Hashed failed sign-in counters (IP and IP+email pair). This is an auth lookup table used
-- before the tenant is known, so it is not tenant-scoped or under RLS; keys are SHA-256
-- hashes and raw IPs/emails are never stored.

-- @stmt
CREATE TABLE IF NOT EXISTS login_attempts (
  key_hash text PRIMARY KEY,
  attempts integer NOT NULL,
  window_start timestamptz NOT NULL,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL,
  data jsonb NOT NULL
);

-- @stmt
CREATE INDEX IF NOT EXISTS login_attempts_updated_at_idx ON login_attempts (updated_at);

-- @stmt
GRANT SELECT, INSERT, UPDATE, DELETE ON login_attempts TO app_user;
