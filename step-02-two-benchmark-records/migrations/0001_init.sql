-- Ledger Desk ambient worker schema.
-- Every tenant table is (org_id, id, data jsonb) and is protected by row-level security.
-- Statements are separated by "-- @stmt" so scripts/migrate.ts can run them one by one.

-- @stmt
CREATE TABLE IF NOT EXISTS principals (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  data jsonb NOT NULL
);

-- @stmt
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user NOLOGIN;
  END IF;
END
$$;

-- @stmt
CREATE TABLE IF NOT EXISTS tenant_configs (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS duties (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS duty_versions (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS duty_audit (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS event_keys (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS wakeups (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS tasks (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS task_revisions (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS drafts (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS notifications (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS briefs (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS decisions (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS approvals (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS standing_grants (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS receipts (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS action_keys (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS outbound_requests (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS qualifications (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS provider_policies (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS routes (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS worker_identities (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS spend_entries (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS activity (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS stops (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS memory_rules (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS sandbox_messages (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS sandbox_payment_runs (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS sandbox_payments (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS snapshots (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

-- @stmt
CREATE TABLE IF NOT EXISTS signals (
  org_id text NOT NULL, id text NOT NULL, data jsonb NOT NULL, PRIMARY KEY (org_id, id)
);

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
    'tenant_configs','duties','duty_versions','duty_audit','event_keys','wakeups','tasks','task_revisions',
    'drafts','notifications','briefs','decisions','approvals','standing_grants','receipts',
    'action_keys','outbound_requests','qualifications','provider_policies','routes',
    'worker_identities','spend_entries','activity','stops','memory_rules',
    'sandbox_messages','sandbox_payment_runs','sandbox_payments','snapshots','signals',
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

-- @stmt
GRANT USAGE ON SCHEMA public TO app_user;

-- @stmt
GRANT SELECT, INSERT, UPDATE ON principals TO app_user;
