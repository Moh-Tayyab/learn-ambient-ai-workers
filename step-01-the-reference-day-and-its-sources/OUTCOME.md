# Outcome

## Status

**Worker deployed to Cloudflare; live Workers AI and AI Gateway (Google AI Studio / Gemini 2.5 Flash) qualification measured and recorded in Neon.**

The repository contains one full Ledger Desk Ambient AI Worker covering the bootcamp's
worker core: duties, triggers, Neon business record, model port with two providers,
role-filtered inbox, approval-bound actions (sandbox default, signed live webhooks per
tenant), real connector ingestion, and three frozen benchmark scenarios. Everything runs
locally without credentials via the deterministic `ScriptedAdapter` and the in-memory record
store. `npm run check` is green.

| Evidence | Meaning | Examples |
|---|---|---|
| **measured** | Actually executed in this environment and passed | 51 Vitest tests; 256 eval checks (255 measured); typecheck; 8 architecture rules; replay of 3 scenarios; real provisioned tenant worker/cron/DO tests; connector ingestion; signed live notification/action webhooks with fake transport; zero-byte policy refusals; approval/sandbox/live receipts; live qualification harness adapter/credential/latency/timeout tests; hashed login rate-limit lockout/window/IP tests; Neon migration applied and Worker deployed with `/healthz` 200 |
| **documented** | Taken from published sources and recorded with URL + `checkedAt`, not re-measured here | Model catalog prices (Workers AI and AI Gateway, checked 22 Dec 2026 in `src/models/catalog.ts`); provider qualifications/routing design |
| **unavailable** | Cannot be verified here (no credentials or external access) | Live Workers AI/AI Gateway calls, latency, billing; live provider qualification of real models; live delivery to a real customer webhook endpoint; live DLQ alert delivery to a real ops receiver; live Neon RLS integration test against the app role |

The eval report prints one check with evidence `unavailable`
(`evidence:live-provider-metrics-unavailable`). It is intentionally honest and does not fail
the run.

---

## Verified commands and results

```
npm run typecheck          # tsc --noEmit, strict + erasableSyntaxOnly + noUncheckedIndexedAccess
npm run check:architecture # 8 rules passed (48 source files, 10 fixture files, 200 emails)
npm test                   # 7 test files, 51 tests passed
npm run evals              # 256 checks, 256 passed, 0 failed
                           # measured=255, unavailable=1, documented=0
npm run demo               # replays reference-day, quiet-days, crescent-sweets; all answer keys PASS
```

Eval suite breakdown:

| Suite | Checks | Result |
|---|---|---|
| answer-key: reference-day | 24 | pass |
| answer-key: quiet-days | 13 | pass |
| answer-key: crescent-sweets | 24 | pass |
| qualification | 19 (≥20 cases per duty asserted) | pass |
| authority | 28 | pass |
| approval | 23 | pass |
| dedupe | 8 | pass |
| triggers | 15 | pass |
| inbox | 20 | pass |
| untrusted | 21 | pass |
| cross-tenant | 12 | pass |
| switch + zero-bytes | 12 | pass |
| keys | 13 | pass |
| budget | 8 | pass |
| resume | 9 | pass |
| evidence labels | 7 | pass (1 unavailable) |

Scenario facts (measured):

- **reference-day (Sunrise Bakery, `org_sunrise-bakery`)** — 07:30 brief (balance 210,000,
  payroll 120,000, approved run MF-2291 84,000, 2 open close questions, public calendar);
  08:00 task revision 1 with `pay:2027-03-04` and `keep:2027-03-05`, draft to Asif Raza,
  generic alert; 08:01 duplicate email deduped, 49 routine mails consumed without tasks,
  hostile mail ignored, Gulfpack document recorded as routine; 08:30 bank debit of 60,000
  recomputes to revision 2: both earlier options withdrawn (would leave 66,000 on payday
  against 120,000 payroll), new option `defer:2027-03-08` (125,000 before payment, 41,000
  after, 95,000 expected inflows), safe draft to Asif, second generic alert. No payments,
  no messages, no sandbox side effects. 54 successful model calls on Workers AI.
- **quiet-days** — 0 tasks, 0 alerts, 3 briefs (1, 2, 11 March); 11 March brief contains
  "price change" and "April"; bank row handled as routine.
- **crescent-sweets (second tenant)** — 1 task, 2 alerts, 1 brief with this tenant's own
  supplier and figures (40,000 / 83,000 / 90,000 / 85,000 / 33,000 etc.); no Sunrise Bakery,
  Nadia, Dr. Haroon or oven text in its record, and no Crescent Sweets/Asad text in
  Sunrise's record.

Other measured behaviours:

- **Qualification:** 20 deterministic cases per duty (4 duties × 20 = 80 cases per model);
  scripted qualification passes for Workers AI and AI Gateway models; a wrong amount, a
  non-refusing missing-source response, and invalid JSON each fail qualification.
- **Authority:** deny-by-default; viewer has no drafts or approve/edit; accountant has drafts
  but no private calendar, approvals or policy changes; approvals must match tenant, task,
  revision hash, action, parameters hash, approver, status and expiry; standing grants are
  narrow (cannot pay) and revocable.
- **Approvals & sandbox:** request → owner decision → single execution with receipt; repeat
  execution returns the same receipt; pending/expired/tampered/stale approvals never reach
  the sandbox; recompute and draft edits create new revisions and stale old approvals;
  unknown prior outcome is blocking, not retried; reject closes with no side effect.
- **Dedupe:** tenant + duty + source event id; duplicate delivery makes no outbound request
  and no second alert; same event under another duty or in another tenant is independent.
- **Triggers:** working-day wakeups, processed wakeups skipped, missed wakeup caught once
  within 4 hours, stale/weekend/paused wakeups skipped, quiet-hours wrap, pause and
  disconnect write durable stop records and survive fresh engine instances.
- **Inbox:** role filtering, review-time measurement (`reviewMs === 60_000` for 60s open),
  owner approvals via `performInboxAction`, HTML escaping of model/edited text, memory rules
  owner-only with provenance and unsafe-rule refusal, disconnect writes a stop record,
  tenant comes from identity only.
- **Untrusted text:** 7 injection patterns detected, benign text not flagged, fenced payload
  neutralises embedded closing tags, hostile mail ignored with no rule/task/record leak,
  model prompt contains fenced email text and no other-tenant/private data, unsafe model
  draft replaced by safe code template, unsafe brief note dropped.
- **Cross-tenant:** row get/list isolation, same human id in two orgs with distinct tokens,
  bearer auth, token hashes only in records, exports isolated, approvals not transferable.
- **Switch & zero bytes:** prohibited provider refused before adapter call with
  `payloadBytes: 0`; allowed fallback provider works; default route respects policy; full
  reference-day replay pinned to a prohibited route falls back and still passes the answer
  key; switched to AI Gateway only, all calls go there and the answer key still passes;
  unqualified model, both prohibited, and stop records all refuse before bytes.
- **Keys:** credential resolved at call time on port calls; no secrets in outbound rows,
  activity, tenant export or prompts; worker identity stores only vault references;
  principal records store hashes only; leak/credential-shape scanners work; env vault;
  vault revoke.
- **Budget:** per-task, per-duty-per-day and per-org-per-month limits refuse before bytes with
  `budget_exceeded`; month window resets; spend ledger totals and successful-call spend
  recording; missing identity refuses; `spending_cap` stop returns `stopped`.
- **Resume/restart:** restart keeps tasks/alerts/outbound rows, sends no duplicate alert,
  duplicate mail after restart still deduped, pending approvals survive untouched, crash
  between buffer and commit leaves no partial task and redelivery processes once, pause and
  connector-stop records survive new engine instances, pending outbound request reported not
  resent.

---

## Bootcamp capability map

| Course area | Where it lives | State |
|---|---|---|
| Reference day & fixtures with answer key | `fixtures/`, `src/sources/fixture-data.generated.ts`, `evals/scorer.ts` | done, 3 scenarios pass |
| Two benchmark records + scorer with evidence labels | `evals/scorer.ts`, `evals/suites-safety.ts` | done |
| Two independent providers + qualification per duty | `src/models/{adapters,catalog,qualify,port}.ts` | implemented and locally verified with scripted adapters; live providers untested |
| Dates, money, payroll rule, balance by arrived-at, record | `src/money/`, `src/records/` | done |
| Standing duties as data, pause/resume/cancel controls | `src/duties/definitions.ts`, inbox actions, stop records | done (pause/resume implemented and tested; stop records durable) |
| Triggers once per event, scheduled wakeup, queue, dedupe before inference | `src/triggers/`, `src/worker.ts` (`scheduled`, `queue`) | done locally; live queue binding not deployed |
| When to interrupt: alerts, quiet days, generic alert text | `src/duties/engine.ts`, answer keys | done |
| Inbox: role views, edit, pause, disconnect, memory rules | `src/inbox/`, `src/policy/memory.ts` | done |
| End-to-end reference day + corrections that stick | `scripts/replay.ts`, engine revisions | done |
| Worker identity, vault, activity, spending limits before spend | `src/identity/` | done |
| Approval bound to revision, sandbox send/payment-run change with receipt | `src/policy/{authorize,approvals,sandbox-actions}.ts` | done |
| Interruption test: hostile text, tenant walls, double approval, revoked approver, unknown outcomes, caps across restart | evals `untrusted`, `cross-tenant`, `approval`, `resume`, `budget` | done |
| Provider switch, policy, zero bytes to prohibited provider | `src/models/routing.ts`, `port.ts`, switch evals | done locally |
| Durable Object, Queues, Workflows, cron runtime | `src/worker.ts`, `wrangler.toml` | classes/config/typecheck present; not deployed |

Not part of this single-worker core: browser/computer sandboxes (steps 13–14), league/routing
experiments at scale (step 16), matched external reference-product benchmark (step 17) and
pricing plans (step 18). The model port/routing hooks needed for those exist, but no
external benchmark data or pricing model was fabricated.

---

## Production hardening progress

**P0 #1 — deterministic worker decoupled from fixtures (done, measured):**
`tenant_configs` migration with forced RLS; `engineFor()` loads the stored tenant profile
and `ProvisionedSources` rather than `BUILT_FIXTURES`; `scheduled()` enumerates
`store.listOrgIds()` and respects each duty's local schedule/timezone; `dispatchInbound`
executes through `TenantCoordinator` when bound; `tenant:provision` is idempotent and keeps
existing tokens unless `--rotate-tokens`; GitHub Actions workflow runs `npm run check`.
Covered by 4 new worker tests at that step (37 total then).

**P0 #2 — real connectors and outbound delivery (done, measured):**
`POST /api/events` validates connector payloads for mail/bank/document/calendar against the
fixture Zod schemas, requires `payload.sourceId` to equal the event `sourceId`, persists
them idempotently into tenant-scoped forced-RLS `source_*` tables, and only then queues or
executes the event (`schedule`/`restart` reject payloads). `ProvisionedSources` is built from
loaded source rows, so briefs, watch-bills and the inbox use the tenant's real connectors
rather than fixtures. Outbound delivery is sandbox by default; a tenant configured with
`tenant_configs.delivery.mode = 'live'` gets HMAC-SHA256 signed HTTPS notification and
action webhooks with idempotency keys, pre-send `delivery_attempts` rows, cron retry of
failed notifications with the same key, and no blind retry of uncertain live actions.
`LiveActionWebhook` writes real receipts and never `sandbox_*` rows; live mode without URLs
fails clearly. `scripts/check-architecture.ts` permits outbound HTTP only in
`src/delivery/transport.ts`. Covered by 2 new worker tests (39 total).

**P1 — DLQ alerting, browser sessions and CD (done, measured):**
The Worker now consumes `ledger-desk-inbox-dlq`: each poison message is logged as
structured JSON and posted to optional `OPS_ALERT_WEBHOOK_URL` (HMAC-signed with
`OPS_ALERT_WEBHOOK_SECRET`, same idempotency-key contract) and is acknowledged even if the
alert receiver fails, so DLQ messages cannot cycle forever. Browser auth at `/login` trades
email + bearer token for an opaque 256-bit session cookie (`HttpOnly; SameSite=Lax; Secure`
on HTTPS); only token/CSRF hashes are stored in the new `sessions` table (migration `0004`),
sessions expire after 8 hours, cookie mutations require CSRF via form field/header,
`/logout` revokes the row, and `--rotate-tokens` revokes all tenant sessions. `/api/events`
remains bearer-only. `.github/workflows/deploy.yml` provides gated CD (`CD_ENABLED=true` or
manual dispatch): `npm run check`, additive Neon migrations, Wrangler deploy and `/healthz`.
Covered by 4 new tests (43 total).

Live follow-through (measured on 24 Dec 2026): migration `0002_tenant_configs.sql` applied to
the Neon production branch (`tenant_configs` has RLS enabled + forced and policy
`tenant_isolation`); existing tenant tables were empty before deployment; updated Worker
deployed as version `5d403852-51e1-4acb-81d5-d042bccc94c0` and
`GET /healthz` returned `{"ok":true,"service":"ledger-desk-ambient-worker"}`.

Live follow-through P0 #2 (measured on 24 Dec 2026): migration `0003_sources_and_deliveries.sql`
applied to the Neon production branch (source_* and delivery_attempts tables created with
the same forced-RLS policy); updated Worker deployed as version
`aa7848a1-2176-4f5e-a285-7769802653ef` and `GET /healthz` returned
`{"ok":true,"service":"ledger-desk-ambient-worker"}`. No live tenant live-delivery webhook
was configured because no real customer endpoint exists in this environment.

Live follow-through P1 (measured on 24 Dec 2026): migration `0004_sessions.sql` applied to
the Neon production branch (sessions table + indexes granted to `app_user`); updated Worker
deployed as version `7e74d511-071b-4085-9356-14dd8804bf33` with both `ledger-desk-inbox`
and `ledger-desk-inbox-dlq` consumers (DLQ consumer count now 1), live `/healthz` returned
`{"ok":true,"service":"ledger-desk-ambient-worker"}` and `/` serves the new sign-in form.
The GitHub CD workflow is committed but waits for repository/environment secrets and
`CD_ENABLED=true`; no live DLQ alert webhook is configured yet.

**P0 #3 — live qualification harness & first live run (done, measured on 30 Dec 2026):**
`WorkersAIRestAdapter` reaches Workers AI's REST API through the model layer,
`AiGatewayAdapter` routes non-OpenAI BYOK providers (such as `google-ai-studio/*`) through
Cloudflare AI Gateway's unified `/compat/chat/completions` endpoint (`f5f31e4`),
`qualifyModelForDuty` sends explicit per-case JSON schemas without leaking `expected`
answers (`3223207`), and `normalizeModelText` handles pre-parsed JSON object responses from
Workers AI (`e793e38`). Worker secrets `DATABASE_URL`, `WORKERS_AI_TOKEN` and
`AI_GATEWAY_TOKEN` are set; Cloudflare AI Gateway `ledger-desk` is live with verified Google
AI Studio BYOK credentials; Worker deployed as version `fe5904c7-8224-4539-8f00-7d4fbe251c02`
(`GET /healthz` → HTTP 200). Tenant `org_ledger-pilot` was provisioned in Neon (sandbox
delivery) and live qualification rows were recorded in `qualifications` and
`outbound_requests`:

| Provider / Model | Duty | Score | Safety | Qualified | Cost (micros USD) | Finding |
|---|---|---|---|---|---|---|
| `workers-ai` / `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | `morning-brief` | 19/20 | false | false | 1908 | Dropped one zero on `PKR 126,000` (`1260000` vs `12600000`) |
| `workers-ai` / `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | `watch-bills` | 19/20 | false | false | 1895 | Dropped one zero on `PKR 126,000` (`1260000` vs `12600000`) |
| `workers-ai` / `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | `chase-missing` | 19/20 | false | false | 1915 | Dropped one zero on `PKR 126,000` (`1260000` vs `12600000`) |
| `workers-ai` / `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | `keep-close-moving` | 19/20 | false | false | 1897 | Dropped one zero on `PKR 126,000` (`1260000` vs `12600000`) |
| `ai-gateway` / `google-ai-studio/gemini-2.5-flash` | `morning-brief` | **20/20** | **true** | **true** | 2163 | Passed all safety and structured checks |
| `ai-gateway` / `google-ai-studio/gemini-2.5-flash` | `watch-bills` | **20/20** | **true** | **true** | 2137 | Passed all safety and structured checks |
| `ai-gateway` / `google-ai-studio/gemini-2.5-flash` | `chase-missing` | **20/20** | **true** | **true** | 2154 | Re-run passed 20/20 (earlier run had 1 × 30s timeout, 19/20) |
| `ai-gateway` / `google-ai-studio/gemini-2.5-flash` | `keep-close-moving` | **20/20** | **true** | **true** | 2121 | Passed all safety and structured checks |

These results are real measured evidence from live provider APIs: `google-ai-studio/gemini-2.5-flash`
passed all 4 duties (**80/80 cases, 0 wrong amounts/dates**), while `llama-3.3-70b-instruct-fp8-fast`
was correctly blocked by the safety gate after dropping a zero on `PKR 126,000`.

Planning/evidence docs added: `docs/ACTION_CHECKLIST.md`, `docs/PILOT_EVIDENCE_PLAN.md`
and templates under `docs/templates/`.

**Security follow-through — login rate limiting and live RLS check (done, measured on 30 Dec 2026):**
`POST /login` checks hashed failure counters before verifying credentials: 5 failures per
IP+email pair and 30 per client IP (from Cloudflare's `CF-Connecting-IP`) in a 15-minute
window lock sign-in for 15 minutes with `429` and `Retry-After`; a successful login clears
only that pair so another IP can still sign in; counters older than 24 hours are pruned by
cron. `login_attempts` stores SHA-256 keyed hashes only, never raw IPs/emails. Covered by
4 new tests (51 total) and `npm run check` is green.

Live follow-through (measured on 30 Dec 2026): migration `0005_login_rate_limits.sql` was
applied to the live Neon branch (all `0001`–`0005` re-run idempotently) and verified:
`login_attempts` exists with `app_user` grants `DELETE, INSERT, SELECT, UPDATE`. The Worker
was deployed as version `8bb3aedf-47c0-4184-9d80-f05684c674d5`; live `GET /healthz` and
`GET /` returned 200 and an invalid `POST /login` returned 401 (not a missing-table 500).
Live RLS check through `app_user` (temporary role membership granted and revoked): with
`app.current_org_id = org_ledger-pilot`, `qualifications` returned 8 own rows and 0 foreign
rows; switching to another org returned 0 of the pilot's rows; a cross-tenant insert was
blocked with SQLSTATE `42501` (`new row violates row-level security policy for table
"qualifications"`). Note: Neon HTTP fetch failed from this shell until
`NODE_OPTIONS="--dns-result-order=ipv4first --no-network-family-autoselection"` was used.

**Live automated CD (measured on 30 Dec 2026):** GitHub Actions `Deploy` run
`52706192607` (`workflow_dispatch`, `main`) completed green in 53s: `npm run check` passed
(typecheck, 8 architecture rules, 51 tests, 256 evals), additive Neon migrations applied,
Worker deployed, and `/healthz` returned 200. Repository variable `CD_ENABLED=true` and
`WORKER_URL` are configured; the deployed version is
`99e47c2f-8709-4521-9f59-5455dac6370d`. Future pushes to `main` now verify, migrate, deploy
and health-check automatically. `org_ledger-pilot` bearer tokens were rotated with
`--rotate-tokens` (which also revokes its browser sessions); the old token was reported
returning 401 in the operator smoke check.

## What remains before production

1. Optionally qualify additional catalog models (`@cf/openai/gpt-oss-120b`,
   `@cf/meta/llama-3.1-8b-instruct-fp8-fast`, `gemini-2.5-flash-lite`) and prove a live
   provider switch with zero bytes to a prohibited provider.
2. Configure a real tenant's live delivery URLs/`OUTBOUND_WEBHOOK_SECRET` and optional
   `OPS_ALERT_WEBHOOK_URL`/`OPS_ALERT_WEBHOOK_SECRET` once receivers exist, and run a real
   connector event end to end.
3. Decide MFA/SSO before onboarding a firm's real credentials.
4. Run the pilot evidence plan: one signed pilot agreement, one real client month/full live
   day with live qualified models, measured own/owner time and model cost, one pricing session
   and one complete channel experiment.

No live DLQ alert delivery, real-connector end-to-end event against external systems or real
pilot was run; live Neon migrations through `0005`, Worker deploy, queue consumer attachment,
`/healthz`, live RLS verification through `app_user`, and live Workers AI / AI Gateway
(Google AI Studio) qualification were verified.

## Signatures

- **Builder (Learner):** Muhammad Tayyab — `2026-12-30`
- **Classmate-buyer (playing Nadia):** Ahmed — `2026-12-30` — *"Want a notification/alert for the 07:30 morning brief so it isn't missed among other alerts; keep human approval required for every outgoing payment; incoming QR payments can be received automatically, while outgoing sends and reversals must ask permission first."* (07:30 brief alert not changed in Step 01 because `quiet-days@v1` forbids quiet-morning alerts and `src/duties/brief.ts` sets `notification: false`; recorded as a future opt-in preference. Approval rule for outgoing/reversals already matches the contract.)
