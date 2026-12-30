# Step 00 notes: Are you ready? Readiness check

Route: On my own
Hours: in class __ · at home __ · total __
Workers: none yet (first Workers are created in step 01 as `ambient-step-01-worker` and `ambient-step-01-sources`)
Resources: none yet (Neon branch `ambient-step-01` is created in step 01)
Models: Workers AI + AI Gateway (Google AI Studio BYOK); first catalog is below

## What I built and how to run it

This is the readiness check for the fork of
`panaversity/learn-ambient-ai-workers` owned by `Moh-Tayyab`
(`https://github.com/Moh-Tayyab/learn-ambient-ai-workers`). The existing worker and
platform built for Ledger Desk live in the separate repository
`https://github.com/Moh-Tayyab/ledger-desk-ambient-worker` and are the source that step 01
will copy into `step-01-the-reference-day-and-its-sources/`.

Status on 30 December 2026: the fork and local clone are set up and the two bootcamp skills
pass their self-tests. Several learner-only records (spending-limit screenshots,
reference-product access, own-words answers and reflection) are still blank below and are
marked `TODO (learner)` — they have not been filled in by guesswork.

## Readiness checks

| # | Check | Result | Evidence (measured on 30 Dec 2026 unless stated) |
| --- | --- | --- | --- |
| 1 | A platform you can build on | Partial — standalone platform works; Academy fork path not present | Source platform: `ledger-desk-ambient-worker` on Cloudflare Workers with Neon Postgres forced RLS, Better Auth replacement (hashed sessions + CSRF + login rate limiting), 51 Vitest tests, 256 eval checks (255 measured, 1 unavailable). Live RLS check through `app_user`: 8 own qualification rows, 0 foreign rows, cross-tenant read 0, cross-tenant insert blocked with SQLSTATE `42501`. Commands: `npm test`, `npm run evals`, `npm run check`. **Gap:** no `learn-ai-native-startup` Academy fork was found on GitHub account `Moh-Tayyab` or in `~` on 30 Dec 2026, so "Academy last step" is unavailable here. |
| 2 | A durable worker with evals | Partial — durable worker and evals pass; Pi/agents versions do not apply | Durable worker uses Cloudflare Durable Objects, Workflows, Queues + DLQ, Cron and Workers AI/AI Gateway. `npm run evals` prints `256 checks, 256 passed, 0 failed (measured=255, documented=0, unavailable=1)`; the unavailable check is `evidence:live-provider-metrics-unavailable`. `npm test` prints 51/51 tests in 7 files. **Gap:** `agents`, `@earendil-works/pi-durable` and `@earendil-works/pi-ai` are not installed or pinned; the worker uses Cloudflare bindings directly instead of Pi Durable. This does not meet the step-00 statement "Pi is 1.8 with `agents` 0.35 or later"; decision needed before step 01. |
| 3 | Git, GitHub, and coding agent | Pass for fork + skills self-tests | Fork created as `Moh-Tayyab/learn-ambient-ai-workers` (fork of `panaversity/learn-ambient-ai-workers`), cloned locally. Work-checker self-test: **60 of 60 tests passed**. Practice-questions self-test: **45 of 45 tests passed**. Git commit/push refusal is a session permission setting to confirm in the user's coding-agent session. |
| 4 | Model accounts with spending limits | Partial — accounts configured live; limit screenshots not captured | Worker secrets `DATABASE_URL`, `WORKERS_AI_TOKEN` and `AI_GATEWAY_TOKEN` are set live; Cloudflare AI Gateway `ledger-desk` has Google AI Studio BYOK configured; Workers AI binding `AI` is deployed. **TODO (learner):** add a dashboard screenshot without account numbers showing the spending limit set before the first call for Workers AI, AI Gateway/Google AI Studio, and any other provider used. |
| 5 | The reference products, recorded honestly | TODO (learner) | **Claude Duet:** TODO (learner) — record available (plan, country, date, test account loaded only with synthetic data, never real mail/calendar/bank) or unavailable (reason, date). **OpenAI Dots:** TODO (learner) — same. This is not filled in by the agent. |

## Market map: Claude Duet and OpenAI Dots vs Ledger Desk worker

Source read: `docs/the-always-on-shift.md` (vendor facts checked 13 December 2026; re-read
30 December 2026). Every vendor row is **documented**, not measured here.

| Function | Claude Duet | OpenAI Dots | Ledger Desk worker coverage | Covered by |
| --- | --- | --- | --- | --- |
| Standing rules / custom rules | Tell Claude once what it can do without asking | Custom Rules allow, require approval or block | Standing duties as versioned data, plain-language review, pause/narrow/cancel | Steps 5, 11 |
| Watching connected apps | Checks connected tools such as email and calendar | Read-only tools in background | Sandbox sources as read-only MCP tools; schedule and event triggers, once per event | Steps 1, 6 |
| Morning brief | Sends a morning brief | Background help toward goals | Scheduled duty run delivered to inbox | Step 6 |
| Finding unassigned work | Picks up tasks before you ask | Looks for ways to help | Proactive task discovery as proposals the owner accepts | Step 5 |
| Knowing when to speak | Brief and alerts | Background work, activity view | Interruption rules, quiet hours, labelled alert precision/recall, quiet days | Step 7 |
| Tasks tab / Activity View | Active, saved and past tasks | Activity View including background work | One private inbox/work list per person with sources, drafts and next decision | Step 8 |
| Keeps working after app closes | Keeps work moving while you're away | Works toward goals after chat closes | Commitments kept in business record in Neon, reloaded after every restart | Steps 4, 9 |
| Asks before important actions | Checks before sensitive messages, payments, deletions | Built-in rules; admins set approval policy | Approval bound to exact revision hash and action key; stale approvals rejected | Step 11 |
| Independent check | Separate safety classifier | Auto-review agent the dot can't skip | Code checks money/dates/payroll; `authorize` checks every action regardless of model | Steps 4, 11 |
| Off-limits actions and secrets | Won't trade securities or move money between accounts; designed not to see passwords | Monitoring can pause/stop work | Rails: no real money, sandbox sends only, secrets never in prompts/traces/logs, outside text is data | Steps 10, 11, 12 |
| Memory you can delete | Account memory, skills, connectors; asks before learning style | Learns priorities from conversations and connected apps | Corrections with scope, provenance, expiry and delete | Step 9 |
| Model choice / portability | Claude Opus by default | GPT-6 Astra / GPT-6.1 Terra; different models per part | Model port with two providers, checkpoint switch, zero bytes to prohibited provider, league table | Steps 3, 15, 16 |
| Its own identity | Works as the user's assistant | Specialist dots have own identity/credentials/access | Worker principal per company, own address, vaulted keys, activity record, spending limits | Step 10 |
| Its own browser, watch and take over | Own cloud browser; you can watch/take over | Own cloud computer and browser to inspect | Browser Run session per company, allow-list, vault sign-ins, approval for submits, take-over loop | Step 13 |
| Its own cloud computer | Own computer in the cloud | Own cloud computer | Linux sandbox per company, started for a duty, stopped after, working files kept, no network/keys | Step 14 |
| Use of a person's own computer/Chrome | With permission, user's Chrome or Mac files | With permission, user's laptop | **Coverage gap** — not built in this bootcamp | — |
| Graphical desktop control | Own computer / browser, not stated as GUI desktop control in the doc | Own cloud computer/browser | **Coverage gap** — not built in this bootcamp | — |
| Built-in connectors | 15,000+ connectors/plugins | Plugins for 4,000+ apps | **Coverage gap** at this scale; MCP servers can be granted per duty | — |
| Voice | Own app on iOS/Android/Mac/web; no voice listed in the doc | Voice calls in ChatGPT | **Coverage gap** — not built in this bootcamp | — |
| Hand work to coding agents | Messages Claude Code sessions/projects | Starts and manages tasks in Codex and ChatGPT Work | **Coverage gap** — not built in this bootcamp | — |

### Chat assistant vs always-on agent (answers in my own words)

TODO (learner): answer the three questions from the step-00 prompt here in your own words,
after checking the live product pages.

## Provider catalog (documented)

All prices are list prices in USD per million tokens from the repo's `src/models/catalog.ts`
(`checkedAt` 22 December 2026 for Workers AI/OpenAI and 30 December 2026 for Gemini; re-check
the live pages before relying on them). Every row is **documented**, not measured billing.
Capabilities are as recorded in the catalog schema (`toolCalling`, `structuredOutput`).

| Provider | Model ID | Input / 1M tok | Output / 1M tok | Tool calling | Structured output | Checked | Link |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Workers AI | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | $0.293 | $2.253 | yes | yes | 2026-12-22 | https://developers.cloudflare.com/workers-ai/platform/pricing/ |
| Workers AI | `@cf/meta/llama-3.1-8b-instruct-fp8-fast` | $0.045 | $0.384 | yes | yes | 2026-12-22 | https://developers.cloudflare.com/workers-ai/platform/pricing/ |
| Workers AI | `@cf/openai/gpt-oss-120b` | $0.350 | $0.750 | yes | yes | 2026-12-22 | https://developers.cloudflare.com/workers-ai/platform/pricing/ |
| AI Gateway / Google AI Studio | `google-ai-studio/gemini-2.5-flash` | $0.300 | $2.500 | yes | yes | 2026-12-30 | https://ai.google.dev/gemini-api/docs/pricing |
| AI Gateway / Google AI Studio | `google-ai-studio/gemini-2.5-flash-lite` | $0.100 | $0.400 | yes | yes | 2026-12-30 | https://ai.google.dev/gemini-api/docs/pricing |
| AI Gateway / OpenAI | `openai/gpt-4.1-mini` | $0.400 | $1.600 | yes | yes | 2026-12-22 | https://platform.openai.com/docs/pricing |
| AI Gateway / OpenAI | `openai/gpt-4o-mini` | $0.150 | $0.600 | yes | yes | 2026-12-22 | https://platform.openai.com/docs/pricing |

Measured live on 30 December 2026 (not just documented): `gemini-2.5-flash` passed all four
duties (80/80 cases, safety passed, `qualified=true`); Workers AI
`@cf/meta/llama-3.3-70b-instruct-fp8-fast` failed safety (19/20 on each duty; dropped a zero
on `PKR 126,000`) and was correctly not qualified.

## Customers who would most value a worker that watches bills unasked

TODO (learner): write one paragraph in your own words, from your Academy discovery notes.

## Reflection

- What I learned: TODO (learner)
- What was hard, and how I got past it: TODO (learner)
- What I will learn next on my own: TODO (learner)

## Gaps and plan

1. **Learner-only records:** spending-limit screenshots (check 4), reference-product access
   (check 5), chat-vs-agent answers, customer paragraph and reflection. These must be written
   by the learner; the work is not counted as done until they are filled in.
2. **Runtime gap:** the bootcamp expects Pi Durable (`agents` 0.35.x +
   `@earendil-works/pi-durable` 1.8); the current worker uses Cloudflare Workers bindings
   directly (Durable Objects, Workflows, Queues, Cron). Deciding whether to keep the current
   runtime or move the worker onto Pi before step 01 is required.
3. **Step 01 port:** place the worker and platform inside
   `step-01-the-reference-day-and-its-sources/` with `package.json`,
   `cloudflare.config.ts`, `sources/`, `fixtures/`, `evals/`, `ARCHITECTURE.md` and
   `scripts/check-architecture.sh`, renamed `ambient-step-01-worker` /
   `ambient-step-01-sources`, and Neon branch `ambient-step-01`.
4. **No `step-00-done` tag yet:** the checklist is not complete until the learner records the
   TODO items above.
