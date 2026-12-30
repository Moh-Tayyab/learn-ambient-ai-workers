# Architecture

Ledger Desk's Ambient AI Worker is one deployable Cloudflare Worker backed by a Neon
Postgres business record. Everything the worker knows is rebuilt from that record; model
output is a proposal that code checks before anything reaches the owner or the sandbox.

```
                     ┌──────────────────────────── Cloudflare Worker ───────────────────────────┐
  Cron / Queue ─────▶│ scheduled() / queue() ─▶ dispatchInbound() ─▶ WorkerEngine              │
  HTTP (bearer/cookie)▶ Hono: /login, /logout, /inbox, /inbox/action, /api/*                 │
                     │     │                                                                     │
                     │     ├─ authenticateBearer()/Session ─▶ Principal (orgId, role) from hash  │
                     │     ├─ CSRF check on cookie mutations; opaque HttpOnly session cookie      │
                     │     ├─ getInboxModel() / performInboxAction()                             │
                     │     │      └─ role view, approvals, memory rules, stop/source controls   │
                     │     ├─ WorkerEngine (duties, triggers, projections, drafts)               │
                     │     │      ├─ RecordStore.transaction(orgId)  (all-or-nothing commit)     │
                     │     │      ├─ ModelPort.call()  ──▶ src/models/adapters.ts ──▶ providers   │
                     │     │      ├─ qualifyModelForDuty() (≥20 cases per duty)                  │
                     │     │      └─ Sandbox via policy/approvals.ts only                          │
                     │     ├─ TenantCoordinator (Durable Object, per-tenant serialisation)        │
                     │     └─ WatchBillsWorkflow (observe → recompute → notify)                   │
                     └───────────────────────────────────────────────────────────────────────────┘
                                  │                                       │
                                  ▼                                       ▼
                     Neon Postgres (FORCE RLS)                  Workers AI + AI Gateway
                     tenant tables + principals                  (second provider, failover)
```

## Modules

| Area | Files | Responsibility |
|---|---|---|
| Contracts | `src/contracts/*` | Zod 4 schemas for common values, fixtures, duties, tasks, events, models, approvals, identity. All parsing/validation is at boundaries. |
| Money & dates | `src/money/{money,calendar,projection,options}.ts` | Integer minor units (paisa/fils), fixed PKT UTC+5 / DXB UTC+4, payroll on the 5th (prior working day on weekends), 15:00 same-day cutoff, balance from bank rows with `arrivedAt <= now`, projections, option builders, memory-rule checks. |
| Record | `src/records/{store,neon-store}.ts`, `migrations/0001_init.sql` | `RecordStore` abstraction with a memory implementation (tests/local dev) and Neon implementation (forced RLS, `app.current_org_id`). Transactions buffer writes per tenant; crash before commit writes nothing. |
| Sources | `src/sources/{sources,untrusted,fixture-lookup,fixture-data.generated}.ts` | Read-only fixture timelines, items, documents, mail, bank, calendar, cash forecast. `untrusted.ts` fences and scans outside text. |
| Identity & keys | `src/identity/{keys,auth,spend,activity}.ts` | `MemoryVault` / `EnvVault` resolve provider credentials at call time only; bearer tokens and browser session/CSRF tokens stored as SHA-256 hashes only; sessions expire/revoke; activity log; spending-limit ledger. |
| Model layer | `src/models/{catalog,schemas,adapters,routing,port,qualify}.ts` | The only code that reaches providers. Catalog prices with source URLs/`checkedAt`; strict response schemas; `ScriptedAdapter`, `WorkersAIAdapter`, `AiGatewayAdapter`; provider policy/routes; `ModelPort` (policy → stops → qualification → budget → call → record); deterministic qualification suites. |
| Policy | `src/policy/{roles,authorize,sandbox-actions,approvals,memory}.ts` | Deny-by-default role matrix, approval validation (revision hash, parameters hash, action key, expiry, approver, tenant), sandbox-only side effects with idempotent receipts, owner-confirmed memory rules that cannot override approvals. |
| Duties | `src/duties/{definitions,parsing,brief,engine}.ts` | Four standing duties as data/versions, source parsers, brief composer, and `WorkerEngine`: timeline replay, morning briefs, watch-bills classification/options/drafts/recompute, dedupe, stop gates, restart handling. |
| Triggers | `src/triggers/{dedupe,schedule}.ts` | Event key claim/check per tenant+duty+source id; working-day wakeups, catch-up-once, quiet hours. |
| Inbox | `src/inbox/{service,web}.ts` | Role-filtered inbox model (`owner`/`accountant`/`viewer`), review-time measurement from inbox open snapshots, action dispatch, HTML rendering with `escapeHtml`. |
| Worker | `src/worker.ts` | Hono routes, bearer/session auth + login/logout and CSRF, scheduled cron ticks, queue + DLQ alert consumer, Durable Object and Workflow classes. |

## Data model

Every tenant table has `(org_id, id, data jsonb)` and forced row-level security. The 29
tenant tables are listed in `TENANT_TABLES` (`src/records/store.ts`):

- **Duty & control:** `duties`, `duty_versions`, `duty_audit`, `stops`, `memory_rules`
- **Events & scheduling:** `event_keys`, `wakeups`, `signals`
- **Work:** `tasks`, `task_revisions`, `drafts`, `notifications`, `briefs`, `decisions`, `snapshots`
- **Approval & sandbox:** `approvals`, `standing_grants`, `action_keys`, `receipts`,
  `sandbox_messages`, `sandbox_payment_runs`, `sandbox_payments`
- **Models & money:** `outbound_requests`, `qualifications`, `provider_policies`, `routes`,
  `worker_identities`, `spend_entries`
- **Audit:** `activity`

`principals` is keyed by `(org_id, id)` in the memory store and by token hash lookup for
authentication; the same human id may exist in multiple organisations. `sessions`
(migration `0004`) is the analogous non-tenant auth lookup table keyed by session token
hash, storing principal/org, expiry and revocation only. The tenant comes from the
authenticated principal or its session, never from a request path or body. Cookie-authenticated
mutations require a CSRF token whose hash is stored on the session; login/logout revoke rows,
and token rotation revokes all sessions for the tenant.

### Transactions and crash safety

`MemoryStore.transaction(orgId)` / Neon equivalents gather writes in an overlay. Reads see
the overlay first; `commit()` applies it atomically. The engine puts the source event key,
task, revision, draft and notification in one transaction, so a crash before commit leaves
no partial task and a redelivery processes exactly once (tested by
`resume:crash-leaves-no-partial-task`). Outbound requests left `pending` across a restart
are reported, never resent.

## Model port

Every model call goes through `ModelPort.call()` (`src/models/port.ts`):

1. Build a deterministic request hash; reject unknown response schemas before any provider work.
2. Resolve candidates: explicit route, configured duty route, then catalog models sorted by
   blended cost.
3. Check tenant provider policy first (prohibited providers are refused with **zero bytes**
   and no adapter call).
4. Check durable stop records (`owner_stop`, `spending_cap`, paused/disconnected duty gates
   are enforced by the engine before reaching the port).
5. Require a passing qualification record for the duty+model (at least 20 deterministic
   cases including amount/date safety, structured output and missing-source refusal).
6. Check spending limits before inference: per task, per duty per local day, per org per
   local month, plus the global cap. Refusals are recorded as `refused` with `payloadBytes: 0`.
7. Resolve the credential at call time from the vault, call the adapter with a timeout,
   validate JSON against the response schema, record tokens/cost/latency in
   `outbound_requests` and `spend_entries`.

`ScriptedAdapter` reads only fenced `<ledgerdesk_payload>` JSON and returns deterministic
responses. `WorkersAIAdapter` uses the `AI` binding; `AiGatewayAdapter` calls the Cloudflare
AI Gateway URL with `fetch`. Both are isolated in `src/models/adapters.ts`.

### Fallback and answer-key invariance

When the configured route is prohibited, the port falls back to the next allowed, qualified
provider; the switch evals rerun the whole reference day pinned to a now-prohibited route and
on AI Gateway only, and the frozen answer key still passes. Refused rows remain zero-byte.

## Duties and triggers

- **Dedupe before inference:** `claimEvent` / `findPriorEvent` use key `dutyId:sourceId`.
  Duplicate deliveries return `duplicate` without outbound requests or alerts.
- **Schedules:** `dueWakeups` emits a wakeup only on working days, skips processed ones,
  catches missed wakeups once (within 4 hours), and respects quiet hours. Paused duties do
  not wake; the schedule event is recorded as `paused`.
- **Morning brief:** Composed by code from verified source facts; an optional model note is
  used only if it passes text checks (no private calendar, other tenant, balances or
  invented facts). Missing sources are labelled unavailable instead of reusing stale data.
- **Watch bills:** On a supplier demand, classification decides relevance (suspicious or
  other-tenant text is ignored). `computeInvoiceOptions` builds options with exact minor
  units; code renders the owner message and flags. The model drafts a reply, but code checks
  every draft for forbidden content and falls back to a safe template. A later bank row
  recomputes the task: old options are marked withdrawn with reasons and a new revision is
  created; prior approvals become stale.

## Approvals and sandbox

- `authorize()` is deny-by-default. Viewing respects role visibility (drafts, private
  calendar). Consequential actions need an approval bound to:
  - `orgId`, `taskId`, `revision`, `revisionHash`
  - `action` and canonical `parametersHash` (including draft body hash)
  - `actionKey` = `task:revision:action:optionId` (idempotency key)
  - a pending/approved status, the exact approver, expiry, and expected task/action.
- `requestApproval` → `decideApproval` → `executeApproval`:
  - only an owner may decide; accountant/viewer are refused;
  - expired, tampered, wrong-approver, cross-tenant or stale approvals never reach the sandbox;
  - an already-executed action key returns the original receipt and sends nothing;
  - reject closes the task with no side effect; decisions (including optional `reviewMs`)
    are recorded in `decisions` and `activity`.
- Editing a draft creates a new task revision and marks earlier approvals stale.
- `Sandbox` is the only writer of `sandbox_*` tables and enforces action-key idempotency.
- Notifications are generic (headline + link text); figures, supplier names, drafts and
  other-company details never appear in alerts (checked by the scorer).

## Inbox

`getInboxModel(store, principal, nowIso, sources)` builds a role-filtered view:

- **owner:** all tasks, drafts, options/figures, private calendar, memory rules,
  notifications, controls.
- **accountant:** tasks/drafts/figures and public calendar; no private calendar, no controls.
- **viewer:** work list only; no drafts, private calendar, controls or alerts.

Actions from `/inbox/action` are validated and dispatched by `performInboxAction`:
`approve_option` / `reject_option` (go through `approveOptionInRevision` or
`decideApproval`), `edit_draft` (new revision + stale approvals), `pause_duty` /
`resume_duty`, `disconnect_source` / `reconnect_source`, memory add/delete (owner only,
provenance `owner_confirmation`), and pending approval decisions. `recordInboxOpen` stores a
snapshot the first time an item is opened; approval decisions measure review time from it.
HTML is escaped with `escapeHtml` before rendering.

## Runtime bindings (`wrangler.toml`)

| Binding | Type | Use |
|---|---|---|
| `AI` | Workers AI | Primary provider adapter |
| `CLOUDFLARE_ACCOUNT_ID`, `AI_GATEWAY_NAME` | Vars/secrets | Second provider via AI Gateway |
| `INBOX_QUEUE` | Queue producer/consumer | Inbound source events + cron wakeups; poison messages go to the DLQ |
| `ledger-desk-inbox-dlq` | Queue consumer | Dead-letter messages are logged as structured JSON and sent to optional signed `OPS_ALERT_WEBHOOK_URL`, then acked |
| `TENANT_COORDINATOR` | Durable Object (`v1`, SQLite) | Serialises work per tenant; tenant comes from verified principal |
| `WATCH_BILLS_WORKFLOW` | Workflow | Observe → recompute → notify cycle over the business record |
| `triggers.crons` | `*/15 * * * *` | Scheduled wakeup ticks; dedupe makes overlaps safe |
| secrets | `DATABASE_URL`, `WORKERS_AI_TOKEN`, `AI_GATEWAY_TOKEN`, `OUTBOUND_WEBHOOK_SECRET`, `OPS_ALERT_WEBHOOK_URL`, `OPS_ALERT_WEBHOOK_SECRET` | Neon connection, vault-resolved provider credentials, live tenant webhook signing, optional DLQ alerts |

## Architecture enforcement

`scripts/check-architecture.ts` (also a Vitest test) fails the build if:

1. any file outside `src/models/` makes a model provider call (`fetch`/AI binding `.run`,
   Cloudflare model URLs); outbound tenant/ops HTTP is confined to `src/delivery/transport.ts`;
2. adapter classes are constructed outside `src/worker.ts` / `src/models/`;
3. inbox, policy, records, triggers, identity, sources, money, crypto or duty helpers
   import `src/models/`;
4. sandbox tables are referenced outside `src/policy/sandbox-actions.ts` (table registry in
   `src/records/store.ts` is the only exception);
5. sandbox side-effecting methods are called outside `src/policy/approvals.ts`;
6. secret env names appear outside vault/identity/worker wiring, or `process.env` is used in
   `src/`;
7. fixtures contain credential shapes, personal email domains or non-reserved domains.
