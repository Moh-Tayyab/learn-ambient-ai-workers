-- Browser sessions for verified principals. Like principals, this is an auth lookup table
-- (looked up by opaque token hash before the tenant is known), so it is not tenant-scoped;
-- each session row names the tenant/principal and expires/revokes independently.

-- @stmt
CREATE TABLE IF NOT EXISTS sessions (
  id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  org_id text NOT NULL,
  data jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

-- @stmt
CREATE INDEX IF NOT EXISTS sessions_org_id_idx ON sessions (org_id);

-- @stmt
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);

-- @stmt
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO app_user;
