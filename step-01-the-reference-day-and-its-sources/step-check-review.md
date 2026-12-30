# Check of step-01-the-reference-day-and-its-sources before commit

Checked on 2026-12-30 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited; seal `62361f7bf0372860`). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** your project session, with `--run`, from the fork root, using **this fork's own** `skills/work-checker/scripts/check.py` (selftest 60/60). `--live` was left out because `NOTES.md` still says the Workers are "TODO after deploy".

## 1. What the code found

5 exception(s), all learner-only evidence — the code and stack are green (typecheck, 67/67 tests, 256/256 evals, architecture check, secrets, all AGENTS.md rails):

- [ ] **"`trace.png` is missing"**. Likely because the trace hasn't been captured yet; `run.md` says so itself: "`trace.png`: pending capture from live Cloudflare Worker / local trace view (not fabricated)." (`run.md`, line 56). Check: capture one real level-0 answer's trace and save it at the step root.
- [ ] **"no `Hours:` line with numbers (layout in docs/notes-template.md)"**. The line exists but is blank: "`Hours: in class __ · at home __ · total __`" (`NOTES.md`, line 4). Check: put your real hours in it.
- [ ] **"the reflection line on what you learned is missing or empty"**. The heading is there with nothing under it: "`- What I learned:`" (`NOTES.md`, line 67).
- [ ] **"the reflection line on what was hard and how you got past it is missing or empty"**. "`- What was hard, and how I got past it:`" (`NOTES.md`, line 68).
- [ ] **"the reflection line on what you will learn next on your own is missing or empty"**. "`- What I will learn next on my own:`" (`NOTES.md`, line 69).

## 2. Claude's review: leads to check yourself

One line per Submission checklist item, in the README's order:

- [ ] **Fixtures v1 (reference-day, quiet-days, crescent-sweets) with timelines and exported forms.** Evidence found: code reports `fixtures/reference-day/v1/`, `quiet-days/v1/`, `crescent-sweets/v1/` all present (`step-check.md`, "Files and run evidence the step asks for").
- [ ] **Answer key frozen and tagged `step-01-key` before any run.** Evidence found: "`No frozen answer key was edited after `step-01-key``" (`step-check.md`), tag exists, commit `4997e396… 2026-12-30 13:27:34 +0500 step-01: fixtures, schemas and frozen answer keys`, which precedes the run evidence (`run.md`, line 3: "Measured on 2026-12-30").
- [ ] **The money check in your own words in `NOTES.md`.** Evidence found: "`## Money check (by hand, from the reference day)`" with the arithmetic "`150,000 - 120,000 + 95,000 - 84,000 = 41,000`" (`NOTES.md`, lines 29 and 48).
- [ ] **`OUTCOME.md`, signed by you and a classmate-buyer.** Can't tell from the files: `OUTCOME.md` exists, but `NOTES.md` line 27 says "`OUTCOME.md` — outcome contract; classmate-buyer signature pending." Get the signature before you submit.
- [ ] **Sources Worker `ambient-step-01-sources` and worker `ambient-step-01-worker`, with their URLs at the top of `NOTES.md`.** Evidence found for the names and URLs: "`Workers: TODO after deploy — https://ambient-step-01-worker.moh-tayyab.workers.dev, https://ambient-step-01-sources.moh-tayyab.workers.dev`" (`NOTES.md`, line 5) and both configs name their Worker `ambient-step-01-<part>` (`step-check.md`). Can't tell from the files: whether they are actually deployed — that is what the "TODO after deploy" is for.
- [ ] **`ARCHITECTURE.md` and a passing architecture check.** Evidence found: "`scripts/check-architecture.sh` passes — yes" (`step-check.md`, "Typecheck, tests, evals and architecture").
- [ ] **`run.md` and `trace.png` for one level-0 answer with its source links, its budget and its cost.** Half found: `run.md` has one case with all three — "`level0-03-payroll-covered`", "`Sources cited (3)`", "`Budget: 1 turn / 10 s / 100,000 micros USD`", "`Measured cost: 556 micros USD`" (`run.md`, lines 34-37). `trace.png` is missing (code exception 1). Note for you: line 37 labels the cost "`scripted local run`" — make sure the trace you capture is of the same run you describe, or say which run each number came from.
- [ ] **Evals: `reference-day` suite, level-0 cases passing, the rest pending with frozen keys.** Evidence found: "`Active level-0 cases: 11 (minimum 8); pending later cases: 4`" and "`All 11 active level-0 cases passed; 4 later cases remain pending.`" (`run.md`, lines 10 and 29), plus the code's "`256 checks, 256 passed, 0 failed`" (`step-check.md`).
- [ ] **Benchmark records: the scenario list both benchmarks will use, in `NOTES.md`.** Evidence found: "`## Scenario list for both benchmarks`" with the three rows `reference-day@v1`, `quiet-days@v1`, `crescent-sweets@v1` (`NOTES.md`, lines 53-59).
- [ ] **Your prompts: `PROMPTS.md`, in order, with a line under each prompt you rewrote.** Evidence found: four prompts in order and a rewrite note — "*Rewritten note:* Explicitly switched from the standalone repo's `wrangler.toml` / direct bindings layout to `cloudflare.config.ts` (`cf` CLI)…" (`PROMPTS.md`, lines 17-21).
- [ ] **Decisions: your design call marked `Me`, committed before the code.** Evidence found: the row "Which standing duties the first release takes on (design call) … | Me |" with three options A/B/C, a reason and "What would change it" (`NOTES.md`, line 20); commit `05c2d46a… 2026-12-30 13:16:48 +0500 step-01: design call` came before `4997e39` (13:27) and before the code. The code follows the choice: `WATCH_BILLS_WORKFLOW` and the `watch-bills` duty are what the config wires up (`cloudflare.config.ts`, lines 44-48).
- [ ] **Reflection: what you learned / what was hard / what you will learn next.** Evidence missing: three empty lines (`NOTES.md`, lines 67-69) — code exceptions 3-5.
- [ ] **Tagged `step-01-done` and pushed.** Evidence missing: code reports "not tagged yet" and "53 changed or new file(s) not committed yet" (`step-check.md`, "Git").

Other leads:

- [ ] **Client role-play still TODO.** "`TODO (learner): classmate-buyer comment — one thing they wanted changed and whether it was changed.`" (`NOTES.md`, line 63). The checklist wants an `OUTCOME.md` signed by a classmate-buyer; both point at the same person.
- [ ] **Use this fork's checker, not `~/.agents/skills/work-checker`.** That installed copy is the *other* bootcamp's (it expects `learn-mcp-step-01`, `@modelcontextprotocol/server` v2 and `claude.png`, and flags this step's correct `ambient-step-01-worker` config). The report in `step-check.md` was regenerated with `skills/work-checker/scripts/check.py` from this repo. If you have a hook or habit pointing at `~/.agents`, update it, per `AGENTS.md` line 312 ("`skills/<name>/` is the source… copy it to `.claude/skills/<name>/` and `.agents/skills/<name>/`").

## 3. Not checked

The deployed Workers (they aren't deployed yet — no `--live`), anything behind sign-in (duty runs, the inbox, each bakery's data), `trace.png` showing what the checklist asks, live runs on each provider, the classmate-buyer's signature, and the tag/push that hasn't happened.

## 4. Your decisions

- [ ] Your real `Hours:` and the three `Reflection:` lines — only you can write them (`NOTES.md`, lines 4 and 67-69).
- [ ] Which trace to capture for `trace.png`, and whether `run.md`'s "scripted local run" cost is the number you want to stand behind (`run.md`, line 37).
- [ ] When to deploy and put the live URLs at the top of `NOTES.md` without the "TODO after deploy" prefix (`NOTES.md`, line 5) — the classmate-buyer signature and the `step-01-done` tag follow from that.
