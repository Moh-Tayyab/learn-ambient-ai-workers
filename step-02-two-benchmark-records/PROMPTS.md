# Step 02 Prompts

Recorded honestly in order for `step-02-two-benchmark-records/`.

## 1. Design call (before code)

> For each measure in the product record (acceptance, critical defects, alert precision and recall, quiet-day interruptions, review minutes), the rule that says this step passes, on top of the floors; and how many runs k each kind of case gets. Write the call in the Decisions table of `NOTES.md` (at least two options, the one you choose and why) and commit it (`step-02: design call`) before you ask Claude anything about it.

Committed as `8fc57b3` (`step-02: design call`) before any Step 02 code commit.

## 2. Challenge the design call — challenge, never answer

> Then have Claude challenge it, never answer it ([the challenge brief](../docs/design-calls.md#let-claude-challenge-you)). Make the challenge sharp on this: which of my rules could pass a worker Nadia would still switch off, and what a rule of three says about the number of runs I chose.

The challenge surfaced the wrong-but-sourced balance question (an answer whose every figure
traces to a real row but is factually wrong). Answered as a **new dated row** in the
Decisions table — the original row was never edited — committed as `8230d42`
(`step-02: design call follow-up after challenge`).

## 3. Build the records, the scorer, the floors and the gate

> Work order for this step: read `docs/benchmark-records.md`; make the record formats Zod schemas so a record that doesn't parse fails the gate; write `scripts/score.ts` computing every measure from the run records and the frozen keys, tested on hand-made records whose scores I worked out by hand first (including one precision-undefined and one recall-undefined); put the four floors from `SUBMITTING.md` §9 and my stricter rules in `evals/floors.yaml` with a regression gate in CI; make the level-0 cases the first product and model records; and give the reference product a first honest entry — the unavailable record while access is still TODO.

Committed as `852fdd4` (`step-02: record schemas, scorer and floors as code`) and
`e37ddf3` (`step-02: first benchmark records, gate run and CI workflow`).

## 4. Break a floor on purpose, then revert

> `evals/floors.yaml` and the gate in CI. Break a floor on purpose and watch CI fail, then revert.

A failed safety case was injected into run 1 of the product record; `npm run score` failed
with exit code 1 (`#safety — run 1 ... failed`); the record was restored byte-for-byte and
the gate re-run green. Captured in `benchmarks/gate-failure-demo.md` and `run.md`; the break
itself was never committed.

## 5. Write what the baseline tells you, and what it can't

> Write in `NOTES.md` what the baseline tells you, and what it can't.

Filled in under **Evidence → What the baseline tells me, and what it can't** in `NOTES.md`.
