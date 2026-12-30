-- Persistent tenant configuration (customer profile) for both fixture and real provisioned tenants.
-- Additive migration: safe to apply to an existing database alongside 0001_init.sql.

-- @stmt
CREATE TABLE IF NOT EXISTS tenant_configs (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
ALTER TABLE tenant_configs ENABLE ROW LEVEL SECURITY;

-- @stmt
ALTER TABLE tenant_configs FORCE ROW LEVEL SECURITY;

-- @stmt
DROP POLICY IF EXISTS tenant_isolation ON tenant_configs;

-- @stmt
CREATE POLICY tenant_isolation ON tenant_configs USING (org_id = current_setting('app.current_org_id', true)) WITH CHECK (org_id = current_setting('app.current_org_id', true));

-- @stmt
GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_configs TO app_user;
