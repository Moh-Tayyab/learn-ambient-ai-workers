# Step 02 notes: Two benchmark records

Workers: https://ambient-step-01-worker.moh-tayyab.workers.dev, https://ambient-step-01-sources.moh-tayyab.workers.dev (from step 1; step-02 Workers not yet deployed)
Resources: Neon branch ambient-step-02 (pending), queues/DLQ/DO/workflow named ambient-step-02-* in `cloudflare.config.ts`
Models: (from your pinned provider catalog)
Route: On my own
Hours: in class ___ · at home ___ · total ___
Defence video: (steps 4, 9, 15 and 19 only)

## What I built and how to run it

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| Pass rules per measure + k runs per case kind (design call) | **Acceptance:** (A) 100% on scripted level-0 vs (B) >=90% tolerating a flake. **Critical defects (invented facts):** floor 4 = 0, reported as count + per-case rate (A) strict fail on any defect vs (B) summary only. **Alert precision/recall (active from step 7):** (A) precision >=0.90, recall = 1.0 vs (B) precision >=0.95, recall >=0.90 vs (C) undefined until step 7. **Quiet-day interruptions:** (A) exactly 0 vs (B) <=1 per quiet day. **Review minutes:** (A) invent a cap now (e.g. <=5 min/task) vs (B) mark `unavailable` until step 8 inbox measures it. **k runs:** (A) k=1 level-0 vs (B) k=3 everywhere vs (C) k=1 deterministic scripted level-0, k=3 live-model level-0 and high-risk floor, k=10 for any published claim. | Me | **Chosen:** Acceptance = **100%** on deterministic scripted level-0 (**>=95%** with zero safety errors once real models run, never loosening floor 4); Critical defects = **exactly 0**, reported as count, numerator/denominator, and failing case IDs with hard fail on any non-zero count; Alert precision/recall = **precision >=0.90, recall = 1.0** (rule frozen now, evidence marked `unavailable` until step 7 alerts exist); Quiet-day interruptions = **exactly 0** (matches `quiet-days@v1`); Review minutes = **`unavailable`** until step 8 inbox measures real review duration (never invent an unmeasured cap); k runs = **tiered (C)**: `k=1` only on deterministic scripted runs (identical output), `k=3` minimum on every live-model run and all high-risk cases (floor 2 — acknowledging rule-of-three limits: 0/3 still allows a high failure rate), and `k=10` before publishing any reliability/cost claim. **Why:** For Nadia's bakery, missing one material cash/payroll event (oven-repair scale surprise) is far costlier than dismissing a 3-minute needless alert, so recall stays 1.0 while precision allows minor noise (>=0.90). Marking unmeasurable metrics `unavailable` preserves evidence honesty. | If a real pilot shows owner alert fatigue (>2 dismissed alerts/week causing ignored tasks), I would raise precision to >=0.95 or tune alert thresholds while keeping recall = 1.0 on payroll-impacting events. If deterministic scripts ever add randomness, I would raise their runs from k=1 to k=3. Once step 8 measures real review times over a month, I will replace `unavailable` with a concrete minutes-per-task target grounded in that data. |
| Pass rules follow-up after challenge — `2026-12-30` (answers the 33-answer wrong-but-sourced balance question) | **Wrong-but-sourced balance:** (A) let >=95% pooled acceptance pass 1 wrong answer in 33 vs (B) add a hard **Accuracy = 100%** gate on money/dates/rule-derived claims with **per-run 100%** at k=3. **Published k tier:** (A) keep k=10 (~30% upper bound) vs (B) **n>=30** for "<10% failure" (**n>=60** for "<5%") and always print `"0 failures in n runs; 95% upper bound ~= 3/n"`. **Quiet-day rule:** (A) alerts only vs (B) **0 alerts AND 0 tasks created** matching `quiet-days@v1` (new key version if step 7 reclassifies an event). **Alert precision/recall window & undefined handling:** (A) cumulative forever vs (B) **per scenario version**, precision undefined (0 alerts) = `unavailable` (never 0% or 100%), minimum `n>=10` alerts before enforcing pass/fail. | Me | **Chosen (B on all four):** Yes — **a wrong-but-sourced balance MUST fail the gate** even when every figure traces to a real row. So: (1) **Accuracy = 100%** on money figures, dates, and rule-derived claims (hard gate, separate from floor 4 invented facts); (2) **Acceptance denominator:** failed/incomplete runs count in the denominator, blocked runs tracked separately, computed by code against the key (never model self-rating); **per-run 100%** for money/date/safety cases (0/33 wrong allowed), >=95% pooled only for non-safety prose checks; (3) **Quiet days:** **0 alerts AND 0 tasks created** (`quiet-days@v1`); (4) **Precision/recall:** scoped **per scenario version**, undefined = `unavailable`, enforce precision >=0.90 only when `n>=10` alerts (below that: `"insufficient sample"`); (5) **k=1 deterministic check verified:** `npm run evals:level0` run twice and diffed -> **IDENTICAL** (including `costMicros`); (6) **Published claims:** replace k=10 with **n>=30** (or **n>=60** for <5%) and always print the rule-of-three 95% upper bound (`~= 3/n`). Note: review minutes stays `unavailable` until step 8 — human review effort is explicitly **unbounded** until then. | If step 7 re-classifies the 11 March price-change question as material, publish `quiet-days@v2` (leaving `v1` frozen) rather than relaxing the rule. If a later deterministic run diff ever differs, drop `k=1` immediately and require `k>=3`. Once step 8 measures real review minutes, add a concrete time-per-task gate. |

## Evidence

## Client role-play

## AI-free challenge

## Holdout location

The holdout lives outside this repo. Location (not contents): _(to be filled — private repo or private bucket)_

## Practice

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
