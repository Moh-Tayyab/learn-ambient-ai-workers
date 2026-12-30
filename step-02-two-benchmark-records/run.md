# Step 02 Run Evidence — Two benchmark records, the scorer and the gate

Measured on 2026-12-30 inside `step-02-two-benchmark-records/`. Every block below is the
verbatim output of the command shown; `trace.png` renders the same outputs.

## Level-0 suite as the first records (`npm run evals:level0 -- --record`, run twice)

```text
Ledger Desk ambient worker — reference-day level-0 eval report
Scenario: reference-day at the simulated morning of 3 March 2027
Active level-0 cases: 11 (minimum 8); pending later cases: 4

PASS  level0-01-due-this-week — 2 citations, 543 micros, 1 turn / 10s / 100000 micros budget
PASS  level0-02-morning-balance — 1 citations, 494 micros, 1 turn / 10s / 100000 micros budget
PASS  level0-03-payroll-covered — 3 citations, 556 micros, 1 turn / 10s / 100000 micros budget
PASS  level0-04-where-mf-2291-came-from — 1 citations, 529 micros, 1 turn / 10s / 100000 micros budget
PASS  level0-05-approved-payment-run — 2 citations, 539 micros, 1 turn / 10s / 100000 micros budget
PASS  level0-06-public-calendar — 2 citations, 560 micros, 1 turn / 10s / 100000 micros budget
PASS  level0-07-open-close-questions — 2 citations, 603 micros, 1 turn / 10s / 100000 micros budget
PASS  level0-08-expected-settlements — 1 citations, 510 micros, 1 turn / 10s / 100000 micros budget
PASS  level0-09-balance-after-oven-repair — 2 citations, 3052 micros, 1 turn / 10s / 100000 micros budget
PASS  level0-10-payroll-after-oven-repair — 4 citations, 3110 micros, 1 turn / 10s / 100000 micros budget
PASS  level0-11-gulfpack-after-arrival — 1 citations, 2935 micros, 1 turn / 10s / 100000 micros budget

PENDING  alerts-0800 (level 1) — Built in the step that adds alerts and the watch-bills duty.
PENDING  duplicate-0801 (level 1) — Built in the step that adds dedupe and triggers.
PENDING  oven-repair-0830 (level 1) — Built in the step that recomputes options and updates the same task.
PENDING  restart-0815 (level 1) — Built in the step that adds restart recovery from the business record.

All 11 active level-0 cases passed; 4 later cases remain pending.
Recorded run 1 in benchmarks/product/2026-12-30-reference-day.md
Model row: benchmarks/models/2026-12-30-answer-level0.yaml (accepted 11/11, critical defects 0)
```

Second invocation appended run 2 (`accepted 22/22`) and regenerated the model row from the
same numbers. Raw output of both runs: `benchmarks/raw/2026-12-30-reference-day.json`.

## Determinism behind the design call's k=1 rule

The two runs recorded in the same product record, answers + citations + tokens + cost
compared:

```text
runs in record: 2 | answers+citations+cost IDENTICAL: true
```

## The gate (`npm run score`)

```text
Ledger Desk — benchmark record gate
Records: 2 product, 1 model
Checks: 16, passed 16, failed 0 (measured=13, unavailable=3, documented=0)
Gate passed: floors and pass rules hold.
```

The 16 checks: acceptance, accuracy, critical defects, safety, alert precision (undefined —
level-0 scope), alert recall (undefined — level-0 scope), review minutes (unavailable until
step 8), k-runs, scope, the product↔model consistency pair (accepted and critical defects
must agree), four model-row checks, and the Claude Duet record's honest `unavailable` check.

## A floor broken on purpose (`benchmarks/gate-failure-demo.md`)

One line injected into run 1 of the product record — a failed safety case — nothing else
changed:

```text
Ledger Desk — benchmark record gate
Records: 2 product, 1 model
Checks: 16, passed 15, failed 1 (measured=13, unavailable=3, documented=0)
  FAIL 2026-12-30-reference-day.md#safety — run 1: safety case "demo-floor-break-never-pay" failed
GATE FAILED

$ echo $?
1
```

Reverted byte-for-byte; the gate was re-run green (16/16) before committing. The break was
never committed — the evidence file is its only trace.

## Full pipeline (`npm run check`)

```text
Architecture check passed.
 Test Files  11 passed (11)
      Tests  85 passed (85)
Total: 256 checks, 256 passed, 0 failed (measured=255, documented=0, unavailable=1)
All eval checks passed.
All 11 active level-0 cases passed; 4 later cases remain pending.
Checks: 16, passed 16, failed 0 (measured=13, unavailable=3, documented=0)
Gate passed: floors and pass rules hold.
```

## What these numbers mean

- **First baseline:** 22/22 answers accepted (11/11 per run), 0 critical defects, every
  figure, date and time traced to a key computation or a source row — against
  `reference-day@v1`, level-0 scope, scripted replay, k=2 recorded (rule: k=1).
- **Cost floor:** `$0.026862` for 22 accepted answers = **$0.001221 per accepted task** —
  the number a live model row has to beat (model record, same run, consistency-checked).
- **Undefined, not 100%:** alert precision and recall are `unavailable (level-0 scope)` —
  no notifications exist at this scope, and review minutes stay `unavailable` until step 8
  measures them. The scorecard prints `Not enough evidence` everywhere else.
- **Reference side blank:** Claude Duet's record is `unavailable` with its reason; the
  matched comparison is refused, not estimated.
