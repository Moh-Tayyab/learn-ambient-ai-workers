# Checker report: step check of step-01-the-reference-day-and-its-sources

Made by the work-checker skill (scripts/check.py). No AI: the same files always give the same report. Saved unedited; to change it, run the check again.

**Read:** `step-01-the-reference-day-and-its-sources/README.md` (its Submission checklist); the files in `step-01-the-reference-day-and-its-sources`; git (tracked files, the design-call commit, tags, changes); `npm run typecheck`, `npm test`, `npm run evals` (recorded answers) and the architecture check; the deployed Workers, opened without signing in

## Exceptions to look into (0)

None found. That means these rules hold, not that the step is right: the review and your own checks still decide.

## What the code checked

**Files and run evidence the step asks for**

| Check | Result |
| --- | --- |
| `NOTES.md` | yes |
| `PROMPTS.md` | yes |
| `run.md` | yes |
| `trace.png` | yes |
| `fixtures/reference-day/v1/` | yes |
| `quiet-days/v1/` | yes |
| `crescent-sweets/v1/` | yes |
| `OUTCOME.md` | yes |
| `ARCHITECTURE.md` | yes |

**NOTES.md**

| Check | Result |
| --- | --- |
| A Route line (one route kept) | yes |
| An Hours line with your hours | yes |
| This step's Worker URLs (ambient-step-01-…) in NOTES.md | yes |
| A practice record (`Practice: 11 of 14 (...)`) | not checked: no `Practice:` line yet: a reminder, not a failure (the questions aren't graded) |
| A Decisions table | yes |
| The Decisions table has a row marked **Me** | yes |
| Reflection: what you learned | yes |
| Reflection: what was hard and how you got past it | yes |
| Reflection: what you will learn next on your own | yes |

**Git and the design call**

| Check | Result |
| --- | --- |
| `.dev.vars` (local secrets) is not committed | yes |
| `.env` (local secrets) is not committed | yes |
| `node_modules/` is not committed | yes |
| `.wrangler/` is not committed | yes |
| `.cloudflare/` is not committed | yes |
| `dist/` (build output) is not committed | yes |
| `traces/` (raw traces) is not committed | yes |
| A lockfile is committed beside `step-01-the-reference-day-and-its-sources/package.json` | yes |
| The design-call commit holds the decision, not code | yes |
| The design-call commit changes NOTES.md | yes |
| Code was committed after the design call | yes |
| No frozen answer key was edited after `step-01-key` | yes |
| The keys were frozen before the first run (`run.md`) was committed | yes |
| Tag step-01-done | yes |
| Everything is committed | not checked: 1 changed or new file(s) not committed yet (review them in GitHub Desktop) |

**Secrets**

| Check | Result |
| --- | --- |
| No key, token, password or connection string in the step's files | yes |

**The bootcamp's stack, tenancy and rails (AGENTS.md)**

| Check | Result |
| --- | --- |
| The step has its own package.json | yes |
| The step has a cloudflare.config.ts | yes |
| No wrangler config: Workers are configured in cloudflare.config.ts | yes |
| No wrangler dependency | yes |
| `step-01-the-reference-day-and-its-sources/cloudflare.config.ts` sets compatibilityDate | yes |
| `step-01-the-reference-day-and-its-sources/cloudflare.config.ts` has no nodejs_compat flag | yes |
| `step-01-the-reference-day-and-its-sources/cloudflare.config.ts` names its Worker ambient-step-01-<part> | yes |
| `step-01-the-reference-day-and-its-sources/sources/cloudflare.config.ts` sets compatibilityDate | yes |
| `step-01-the-reference-day-and-its-sources/sources/cloudflare.config.ts` has no nodejs_compat flag | yes |
| `step-01-the-reference-day-and-its-sources/sources/cloudflare.config.ts` names its Worker ambient-step-01-<part> | yes |
| No earlier step's Worker name left in the config | yes |
| Zod 4 | yes |
| A `typecheck` script | yes |
| A `test` script | yes |
| A `deploy` script | yes |
| Only src/models/ talks to a model (rail 2) | yes |
| The model port (src/models/) is in the step | yes |
| No data kept in a Worker's memory between requests (rail 1) | yes |
| A run budget in the code (rail 9) | yes |
| No tool input takes a company or user ID (rail 7) | yes |
| ARCHITECTURE.md is in the step | yes |
| scripts/check-architecture.sh is in the step | yes |
| The `reference-day` suite has cases in evals/cases/reference-day/ | yes |
| Every email address in the fixtures and run evidence is on a reserved domain (example.com, example.org, .test) | yes |

**Exam rules**

| Check | Result |
| --- | --- |
| No mock question copied into a file you wrote | yes |

**Typecheck, tests, evals and architecture (--run)**

| Check | Result |
| --- | --- |
| `step-01-the-reference-day-and-its-sources`: `npm run typecheck` passes | yes |
| `step-01-the-reference-day-and-its-sources`: `npm test` passes | yes |
| `step-01-the-reference-day-and-its-sources`: `test` summary | yes: Test Files  10 passed (10) / Tests  67 passed (67) / Duration  3.93s (transform 4.48s, setup 0ms, import 10.13s, tests 5.88s, environment 3ms) |
| `step-01-the-reference-day-and-its-sources`: `npm run evals` passes | yes |
| `step-01-the-reference-day-and-its-sources`: `evals` summary | yes: suite                          checks   failed   evidence / Total: 256 checks, 256 passed, 0 failed (measured=255, documented=0, unavailable=1) / All eval checks passed. |
| `step-01-the-reference-day-and-its-sources/scripts/check-architecture.sh` passes | yes |

**The live Workers (--live)**

| Check | Result |
| --- | --- |
| `https://ambient-step-01-worker.moh-tayyab.workers.dev` answers | yes |
| `https://ambient-step-01-sources.moh-tayyab.workers.dev` answers | yes |
| Anything behind sign-in | not checked: the checker never signs in and never calls a model, so the worker's duty runs, the inbox and each bakery's data are yours to test, signed in as Sunrise Bakery and as Crescent Sweets (your run.md and trace.png) |

**Saved checker reports**

| Check | Result |
| --- | --- |
| `step-01-the-reference-day-and-its-sources/step-check.md` is unedited | yes |


Seal (lets `stepcheck` confirm this report is unedited): b340f6189e0154f5
