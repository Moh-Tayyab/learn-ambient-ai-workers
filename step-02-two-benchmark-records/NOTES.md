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
