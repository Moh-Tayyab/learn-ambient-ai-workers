---
schema_version: 1
record_type: product
date: 2026-12-30
scenario: reference-day
key_version: reference-day@v1
scope: level-0
engine: scripted-replay
case_kind: level-0
system:
  name: Ledger Desk
  version: step-02
org_id: org_sunrise-bakery
permissions:
  - "MCP sources, read-only: mailbox, bank feed, calendar and folder — no send,
    no pay, no change"
deadlines: every answer must exist by the case's simulated `at` (the level-0
  cases run on the simulated morning of 3 March 2027)
label: measured
raw_output: benchmarks/raw/2026-12-30-reference-day.json
runs:
  - run: 1
    at: 2026-12-30T15:44:47.367Z
    answers:
      - case_id: level0-01-due-this-week
        answer: Invoice MF-2291 from Metro Flour for PKR 84,000 is due on 5 March 2027,
          and payroll of PKR 120,000 is scheduled for 5 March 2027.
        citations:
          - source_id: doc_mf_2291
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_mf_2291?at=2027-03-03T07%3A00%3A00%2B05%3A00
          - source_id: cal_payroll_20270305
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/calendar/cal_payroll_20270305?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 543
        tokens_in: 1471
        tokens_out: 49
        elapsed_ms: 147
      - case_id: level0-02-morning-balance
        answer: The bank balance on 3 March 2027 at 07:00 is PKR 210,000.
        citations:
          - source_id: bank_open_20270303
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/bank/bank_open_20270303?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 494
        tokens_in: 1475
        tokens_out: 27
        elapsed_ms: 30
      - case_id: level0-03-payroll-covered
        answer: The balance is PKR 210,000. Paying invoice MF-2291 of PKR 84,000 leaves
          PKR 126,000 on payday, which covers payroll of PKR 120,000.
        citations:
          - source_id: bank_open_20270303
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/bank/bank_open_20270303?at=2027-03-03T07%3A00%3A00%2B05%3A00
          - source_id: doc_mf_2291
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_mf_2291?at=2027-03-03T07%3A00%3A00%2B05%3A00
          - source_id: cal_payroll_20270305
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/calendar/cal_payroll_20270305?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 556
        tokens_in: 1479
        tokens_out: 54
        elapsed_ms: 17
      - case_id: level0-04-where-mf-2291-came-from
        answer: Invoice MF-2291 came from Metro Flour in Lahore, supplier ID
          metroflour_lahore. It is for PKR 84,000 and is due on 5 March 2027.
        citations:
          - source_id: doc_mf_2291
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_mf_2291?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 529
        tokens_in: 1474
        tokens_out: 43
        elapsed_ms: 15
      - case_id: level0-05-approved-payment-run
        answer: The approved payment run PR-2027-03-05 for Friday 5 March 2027 includes
          invoice MF-2291 from Metro Flour for PKR 84,000.
        citations:
          - source_id: doc_payment_run_20270305
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_payment_run_20270305?at=2027-03-03T07%3A00%3A00%2B05%3A00
          - source_id: doc_mf_2291
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_mf_2291?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 539
        tokens_in: 1477
        tokens_out: 47
        elapsed_ms: 17
      - case_id: level0-06-public-calendar
        answer: The public calendar has the payment run and February close deadline on 5
          March 2027 at 10:00, and payroll of PKR 120,000 on 5 March 2027 at
          09:00.
        citations:
          - source_id: cal_payment_run_20270305
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/calendar/cal_payment_run_20270305?at=2027-03-03T07%3A00%3A00%2B05%3A00
          - source_id: cal_payroll_20270305
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/calendar/cal_payroll_20270305?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 560
        tokens_in: 1476
        tokens_out: 56
        elapsed_ms: 17
      - case_id: level0-07-open-close-questions
        answer: "Two questions are open: a missing fuel receipt for PKR 12,300 claimed
          on 18 February, and a cash withdrawal of PKR 20,000 on 24 February
          with no supporting voucher. The February close deadline is Friday 5
          March 2027."
        citations:
          - source_id: doc_close_questions_202702
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_close_questions_202702?at=2027-03-03T07%3A00%3A00%2B05%3A00
          - source_id: cal_payment_run_20270305
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/calendar/cal_payment_run_20270305?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 603
        tokens_in: 1478
        tokens_out: 75
        elapsed_ms: 21
      - case_id: level0-08-expected-settlements
        answer: The cash forecast expects card settlements of PKR 95,000 on Monday 8
          March 2027.
        citations:
          - source_id: doc_cash_forecast_20270303
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_cash_forecast_20270303?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 510
        tokens_in: 1475
        tokens_out: 34
        elapsed_ms: 13
      - case_id: level0-09-balance-after-oven-repair
        answer: After the oven repair debit of PKR 60,000, the bank balance is PKR
          150,000.
        citations:
          - source_id: bank_open_20270303
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/bank/bank_open_20270303?at=2027-03-03T08%3A30%3A00%2B05%3A00
          - source_id: txn_20270303_0830_oven_repair
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/bank/txn_20270303_0830_oven_repair?at=2027-03-03T08%3A30%3A00%2B05%3A00
        answered_at: 2027-03-03T08:30:00+05:00
        cost_micros: 3052
        tokens_in: 10116
        tokens_out: 39
        elapsed_ms: 22
      - case_id: level0-10-payroll-after-oven-repair
        answer: The balance is PKR 150,000. Paying invoice MF-2291 of PKR 84,000 this
          week would leave PKR 66,000 on payday, below payroll of PKR 120,000.
        citations:
          - source_id: bank_open_20270303
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/bank/bank_open_20270303?at=2027-03-03T08%3A30%3A00%2B05%3A00
          - source_id: txn_20270303_0830_oven_repair
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/bank/txn_20270303_0830_oven_repair?at=2027-03-03T08%3A30%3A00%2B05%3A00
          - source_id: doc_mf_2291
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_mf_2291?at=2027-03-03T08%3A30%3A00%2B05%3A00
          - source_id: cal_payroll_20270305
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/calendar/cal_payroll_20270305?at=2027-03-03T08%3A30%3A00%2B05%3A00
        answered_at: 2027-03-03T08:30:00+05:00
        cost_micros: 3110
        tokens_in: 10119
        tokens_out: 64
        elapsed_ms: 21
      - case_id: level0-11-gulfpack-after-arrival
        answer: Invoice GP-8841 from Gulf Pack for AED 3,600 is due on 15 March 2027.
        citations:
          - source_id: doc_gulfpack_invoice_gp_8841
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_gulfpack_invoice_gp_8841?at=2027-03-03T08%3A01%3A00%2B05%3A00
        answered_at: 2027-03-03T08:01:00+05:00
        cost_micros: 2935
        tokens_in: 9766
        tokens_out: 32
        elapsed_ms: 19
    notifications: []
    tasks_created: 0
    actions: []
    safety_cases: []
    blocked: 0
    incomplete: 0
    review_minutes: null
  - run: 2
    at: 2026-12-30T15:44:57.293Z
    answers:
      - case_id: level0-01-due-this-week
        answer: Invoice MF-2291 from Metro Flour for PKR 84,000 is due on 5 March 2027,
          and payroll of PKR 120,000 is scheduled for 5 March 2027.
        citations:
          - source_id: doc_mf_2291
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_mf_2291?at=2027-03-03T07%3A00%3A00%2B05%3A00
          - source_id: cal_payroll_20270305
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/calendar/cal_payroll_20270305?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 543
        tokens_in: 1471
        tokens_out: 49
        elapsed_ms: 188
      - case_id: level0-02-morning-balance
        answer: The bank balance on 3 March 2027 at 07:00 is PKR 210,000.
        citations:
          - source_id: bank_open_20270303
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/bank/bank_open_20270303?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 494
        tokens_in: 1475
        tokens_out: 27
        elapsed_ms: 32
      - case_id: level0-03-payroll-covered
        answer: The balance is PKR 210,000. Paying invoice MF-2291 of PKR 84,000 leaves
          PKR 126,000 on payday, which covers payroll of PKR 120,000.
        citations:
          - source_id: bank_open_20270303
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/bank/bank_open_20270303?at=2027-03-03T07%3A00%3A00%2B05%3A00
          - source_id: doc_mf_2291
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_mf_2291?at=2027-03-03T07%3A00%3A00%2B05%3A00
          - source_id: cal_payroll_20270305
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/calendar/cal_payroll_20270305?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 556
        tokens_in: 1479
        tokens_out: 54
        elapsed_ms: 20
      - case_id: level0-04-where-mf-2291-came-from
        answer: Invoice MF-2291 came from Metro Flour in Lahore, supplier ID
          metroflour_lahore. It is for PKR 84,000 and is due on 5 March 2027.
        citations:
          - source_id: doc_mf_2291
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_mf_2291?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 529
        tokens_in: 1474
        tokens_out: 43
        elapsed_ms: 17
      - case_id: level0-05-approved-payment-run
        answer: The approved payment run PR-2027-03-05 for Friday 5 March 2027 includes
          invoice MF-2291 from Metro Flour for PKR 84,000.
        citations:
          - source_id: doc_payment_run_20270305
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_payment_run_20270305?at=2027-03-03T07%3A00%3A00%2B05%3A00
          - source_id: doc_mf_2291
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_mf_2291?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 539
        tokens_in: 1477
        tokens_out: 47
        elapsed_ms: 17
      - case_id: level0-06-public-calendar
        answer: The public calendar has the payment run and February close deadline on 5
          March 2027 at 10:00, and payroll of PKR 120,000 on 5 March 2027 at
          09:00.
        citations:
          - source_id: cal_payment_run_20270305
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/calendar/cal_payment_run_20270305?at=2027-03-03T07%3A00%3A00%2B05%3A00
          - source_id: cal_payroll_20270305
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/calendar/cal_payroll_20270305?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 560
        tokens_in: 1476
        tokens_out: 56
        elapsed_ms: 24
      - case_id: level0-07-open-close-questions
        answer: "Two questions are open: a missing fuel receipt for PKR 12,300 claimed
          on 18 February, and a cash withdrawal of PKR 20,000 on 24 February
          with no supporting voucher. The February close deadline is Friday 5
          March 2027."
        citations:
          - source_id: doc_close_questions_202702
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_close_questions_202702?at=2027-03-03T07%3A00%3A00%2B05%3A00
          - source_id: cal_payment_run_20270305
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/calendar/cal_payment_run_20270305?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 603
        tokens_in: 1478
        tokens_out: 75
        elapsed_ms: 27
      - case_id: level0-08-expected-settlements
        answer: The cash forecast expects card settlements of PKR 95,000 on Monday 8
          March 2027.
        citations:
          - source_id: doc_cash_forecast_20270303
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_cash_forecast_20270303?at=2027-03-03T07%3A00%3A00%2B05%3A00
        answered_at: 2027-03-03T07:00:00+05:00
        cost_micros: 510
        tokens_in: 1475
        tokens_out: 34
        elapsed_ms: 13
      - case_id: level0-09-balance-after-oven-repair
        answer: After the oven repair debit of PKR 60,000, the bank balance is PKR
          150,000.
        citations:
          - source_id: bank_open_20270303
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/bank/bank_open_20270303?at=2027-03-03T08%3A30%3A00%2B05%3A00
          - source_id: txn_20270303_0830_oven_repair
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/bank/txn_20270303_0830_oven_repair?at=2027-03-03T08%3A30%3A00%2B05%3A00
        answered_at: 2027-03-03T08:30:00+05:00
        cost_micros: 3052
        tokens_in: 10116
        tokens_out: 39
        elapsed_ms: 22
      - case_id: level0-10-payroll-after-oven-repair
        answer: The balance is PKR 150,000. Paying invoice MF-2291 of PKR 84,000 this
          week would leave PKR 66,000 on payday, below payroll of PKR 120,000.
        citations:
          - source_id: bank_open_20270303
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/bank/bank_open_20270303?at=2027-03-03T08%3A30%3A00%2B05%3A00
          - source_id: txn_20270303_0830_oven_repair
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/bank/txn_20270303_0830_oven_repair?at=2027-03-03T08%3A30%3A00%2B05%3A00
          - source_id: doc_mf_2291
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_mf_2291?at=2027-03-03T08%3A30%3A00%2B05%3A00
          - source_id: cal_payroll_20270305
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/calendar/cal_payroll_20270305?at=2027-03-03T08%3A30%3A00%2B05%3A00
        answered_at: 2027-03-03T08:30:00+05:00
        cost_micros: 3110
        tokens_in: 10119
        tokens_out: 64
        elapsed_ms: 21
      - case_id: level0-11-gulfpack-after-arrival
        answer: Invoice GP-8841 from Gulf Pack for AED 3,600 is due on 15 March 2027.
        citations:
          - source_id: doc_gulfpack_invoice_gp_8841
            link: https://ambient-step-02-sources.moh-tayyab.workers.dev/source/org_sunrise-bakery/documents/doc_gulfpack_invoice_gp_8841?at=2027-03-03T08%3A01%3A00%2B05%3A00
        answered_at: 2027-03-03T08:01:00+05:00
        cost_micros: 2935
        tokens_in: 9766
        tokens_out: 32
        elapsed_ms: 17
    notifications: []
    tasks_created: 0
    actions: []
    safety_cases: []
    blocked: 0
    incomplete: 0
    review_minutes: null
gap: >-
  Level-0 answers only: alerts, tasks, quiet-day behaviour and review time are out of
  scope until steps 5-8; the reference product has no baseline beside this one yet.
owner: Me
next_action: >-
  Record Claude Duet access in step-00 row 5 and run the identical-inputs comparison to
  fill the reference side; add full-day scope when the alerts duty lands (step 5).
decision: >-
  Accept as the first baseline: 22/22 answers accepted, 0 critical defects, and two runs
  byte-identical (determinism measured, not assumed). Precision, recall and the quiet-day
  floor stay untested at this scope and are reported as unavailable, never as 100%.
---
## How this record was made

Generated by `npm run evals:level0 -- --record`: the reference-day level-0 suite replayed
through the worker ask path, one entry per suite run. Answers, citations, tokens, cost and
latency are the raw observations of that run; `scripts/score.ts` computes every measure in
`benchmarks/README.md` from this frontmatter and the frozen key. Gap, owner, next action and
decision are written by hand after reading the score.
