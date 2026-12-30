---
schema_version: 1
record_type: product
date: 2026-12-30
scenario: reference-day
key_version: reference-day@v1
scope: level-0
engine: live-model
case_kind: level-0
system:
  name: Claude Duet
  version: unknown
org_id: org_sunrise-bakery
permissions:
  - >-
    none — no test account, connector or source export was ever set up for Claude Duet,
    so it received no inputs at all
deadlines: >-
  the same rule as our worker (every answer by the case's simulated `at` on the morning of
  3 March 2027) — never exercised, because no run happened
label: unavailable
unavailable_reason: >-
  No access established as of 2026-12-30: step-00 row 5 (the reference products, recorded
  honestly) is still TODO — no plan, region, version or synthetic-data test account has
  been recorded, so there was nothing to run the reference day on. Re-baseline and keep
  this row when access exists.
runs: []
gap: >-
  The reference side of the comparison is blank: every Claude Duet cell in the scorecard
  stays unavailable and no matched verdict can be computed for reference-day@v1.
owner: Me
next_action: >-
  Record plan, region, date and a synthetic-data-only test account in step-00 row 5, run
  the identical-inputs comparison on the reference day, then re-baseline and keep this
  original comparison (docs/benchmark-records.md).
decision: >-
  Leave the cells blank rather than fill them from a vendor description: a documented
  feature is a reason to test, not a result (docs/benchmark-records.md, evidence labels).
---

# Claude Duet — reference-day baseline: unavailable

This record exists so the comparison has an honest shape before it has numbers. Claude
Duet is the bootcamp's reference product, and as of 2026-12-30 no access to it has been
established in this fork: `step-00-readiness-check/NOTES.md` row 5 is still `TODO`, which
is a learner-only record — plan, region, date and a test account loaded only with
synthetic data.

Because the label is `unavailable`, `scripts/score.ts` computes **no measures** from this
record and the gate treats it as an honest gap, not a failed run: the matched comparison
in `benchmarks/README.md` stays uncomputed, and every Duet cell in
`benchmarks/scorecard.md` reads `Unavailable: <reason> (2026-12-30)`. Nothing here is
filled from a vendor page, a classmate's numbers or an estimate.

When access exists: run the reference day with the same exported fixtures, permissions and
deadlines as `2026-12-30-reference-day.md`, write a `measured` record beside this one, and
keep this original comparison — a re-baseline does not erase the gap it replaced.
