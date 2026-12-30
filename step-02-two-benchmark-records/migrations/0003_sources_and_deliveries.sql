-- Real connector source records and outbound delivery attempts, both tenant-scoped with
-- forced row-level security. Additive migration: safe on an existing database.

-- @stmt
CREATE TABLE IF NOT EXISTS source_mail (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS source_bank_rows (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS source_calendar (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS source_documents (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS delivery_attempts (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'source_mail','source_bank_rows','source_calendar','source_documents','delivery_attempts'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = current_setting(''app.current_org_id'', true)) WITH CHECK (org_id = current_setting(''app.current_org_id'', true))',
      t
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
  END LOOP;
END
$$;
