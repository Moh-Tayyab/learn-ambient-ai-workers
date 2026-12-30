# Step 01 Run Evidence — Reference Day Level-0 Answer

Measured on 2026-12-30 inside `step-01-the-reference-day-and-its-sources/`.

## Level-0 Evaluation Run (`npm run evals:level0`)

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
PENDING  oven-repair-0830 (level 1) — Built in the step that adds recomputes options and updates the same task.
PENDING  restart-0815 (level 1) — Built in the step that adds restart recovery from the business record.

All 11 active level-0 cases passed; 4 later cases remain pending.
```

## Example Level-0 Check Summary (with budget, cost and source links)

- **Case:** `level0-03-payroll-covered` (Sunrise Bakery, `org_sunrise-bakery`)
- **Sources cited (3):** bank feed balance (`210,000` PKR at 07:00), approved payment run (`MF-2291`, `84,000` PKR due Friday 5 March 2027), payroll rule (`120,000` PKR due Friday 5 March 2027)
- **Budget:** `1 turn / 10 s / 100,000 micros USD` (`8 turns, 60 s, USD 0.05` ceiling per run)
- **Measured cost:** `556 micros USD` (`$0.000556`) — scripted local run

## Full Reference-Day Replay (`npm run demo -- reference-day`)

- **Answer key:** `PASS (24/24)`
- **Model calls (`outbound_requests`):** `workers-ai: ok=54 refused=0 (zeroByte=0) costMicros=14417 tokens=16386/4248`
- **Business record:** `tasks=1`, `revisions=2`, `drafts=2`, `briefs=1`, `notifications=2`, `activity=62`
- **Side effects:** `approvals=0 decisions=0 sandboxMessages=0 sandboxPayments=0 sandboxRunChanges=0`
- **Key outcome:** At 08:00, `pay:2027-03-04` and `keep:2027-03-05` leave `126,000` PKR before the `120,000` PKR payroll. At 08:30, after the `60,000` PKR oven-repair debit (`150,000` PKR balance), both earlier options are withdrawn (`66,000 < 120,000`) and replaced by `defer:2027-03-08` (`125,000` PKR before payment, `41,000` PKR after payment assuming `95,000` PKR card settlements).

## Full Check Suite (`work-checker --run`)

- `npm run typecheck`: PASS
- `npm test`: **10 test files, 67/67 passed**
- `npm run evals`: **256 checks, 256 passed, 0 failed** (`measured=255, documented=0, unavailable=1`)
- `scripts/check-architecture.sh`: PASS

## Trace Evidence

- `trace.png`: real screenshot captured from Cloudflare AI Gateway (`ledger-desk` → Logs, `2026-12-30 12:13:34–12:14:03 GMT+5`) showing live `google/gemini-2.5-flash` calls (input/output tokens, duration `493 ms–8,353 ms`, cost `$0.00007780–$0.00015120`, all succeeded). Note: this trace is from the live AI Gateway `chase-missing` qualification re-run, separate from the scripted local level-0 run summarized above.
