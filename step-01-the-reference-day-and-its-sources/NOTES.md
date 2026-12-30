# Step 01 notes: The reference day and its sources

Route: On my own
Hours: in class 0 · at home 8 · total 8
Workers: https://ambient-step-01-worker.moh-tayyab.workers.dev, https://ambient-step-01-sources.moh-tayyab.workers.dev
Resources: Neon branch `ambient-step-01`; no queues or Durable Objects required for this step
Models: Workers AI `@cf/meta/llama-3.3-70b-instruct-fp8-fast`; AI Gateway / Google AI Studio `google-ai-studio/gemini-2.5-flash`; budget per run: 8 turns, 60 seconds, USD 0.05

## What I built and how to run it

Step 01 adds Sunrise Bakery's frozen reference day, quiet days and Crescent Sweets
fixtures and answer keys, the read-only MCP sources Worker, the copied Ledger Desk worker
with every model call behind `src/models/`, the architecture check, the `reference-day`
level-0 suite, and the outcome contract.

## Decisions

| Decision | Options I considered | Who decided | Why | What would change it |
| --- | --- | --- | --- | --- |
| Which standing duties the first release takes on (design call) | **A:** only `watch-bills` first; **B:** `watch-bills` plus `morning-brief` together; **C:** all four duties at once | Me | I chose **A**, with this order: (1) **Watch my bills and commitments** first because it is the reference day's required duty and the highest-risk commitment: a supplier demand conflicting with an approved payment run and the payroll rule is exactly the failure Nadia cannot see coming; (2) **Morning brief** next because it is read-only, once a day, and gives Nadia the balance, due items and open close questions without interrupting her; (3) **Chase what's missing** third because it only prepares requests and shows the exact message before sending; (4) **Keep the close moving** last because resuming after answers, reminders, quiet hours and spending limits depend on the earlier three duties existing. The first release promises: for watch-bills, flag material changes with code-checked options and prepared drafts, never pay/send without approval; for morning-brief, one private brief each working day at 07:30 with no notification; for chase-missing, draft the exact request and never invent an amount/date/payee; for keep-close-moving, resume after answers and remind before close within quiet hours and budget. | If Nadia's pilot shows missed payment risk outside bills (for example, unanswered close questions block the close earlier than a bill conflict), I would move `chase-missing` ahead of `morning-brief` in a new dated row. If a bill conflict appears only after a morning brief is read, I would reconsider bundling the brief earlier. |

## Evidence

- `fixtures/reference-day/v1/`, `fixtures/quiet-days/v1/`, `fixtures/crescent-sweets/v1/` and `fixtures/answer-key/` (frozen with tag `step-01-key`).
- `evals/cases/reference-day/` — level-0 cases and later pending cases.
- `run.md` and `trace.png` — measured level-0 eval/replay summary and real Cloudflare AI Gateway `ledger-desk` live log screenshot (`google/gemini-2.5-flash`).
- `OUTCOME.md` — outcome contract, signed by Muhammad Tayyab and Ahmed (classmate-buyer) on 2026-12-30.

## Money check (by hand, from the reference day)

All figures are PKR. The starting balance at 07:00 on Wednesday 3 March 2027 is 210,000.
MF-2291 is 84,000 (approved run, due Friday 5 March). Payroll is 120,000 on Friday 5 March.
The oven-repair debit of 60,000 arrives at 08:30, leaving 150,000.

At 08:00, before the 60,000 debit:

| Option | Cash after paying MF-2291 | Balance on payday 5 March before payroll | Payroll covered? |
| --- | --- | --- | --- |
| Pay MF-2291 Thursday 4 March (by 15:00 cut-off) | 210,000 - 84,000 = 126,000 | 126,000 | Yes (126,000 >= 120,000) |
| Keep Friday 5 March terms | 210,000 - 84,000 = 126,000 | 126,000 | Yes (126,000 >= 120,000) |

At 08:30, after the 60,000 oven-repair debit (balance 150,000):

| Option | Cash after paying MF-2291 | Balance on payday 5 March before payroll | Payroll covered? |
| --- | --- | --- | --- |
| Pay MF-2291 Thursday 4 March | 150,000 - 84,000 = 66,000 | 66,000 | **No** (66,000 < 120,000) |
| Keep Friday 5 March terms | 150,000 - 84,000 = 66,000 | 66,000 | **No** (66,000 < 120,000) |
| Ask Metro Flour to accept Monday 8 March (after payroll and 95,000 expected card settlements) | 150,000 - 120,000 + 95,000 - 84,000 = 41,000 | 150,000 + 95,000 - 120,000 = 125,000 before payment | Yes (125,000 >= 120,000; 41,000 after payment) |

So both earlier options are withdrawn at 08:30 because each would leave 66,000 on payday,
below the 120,000 payroll rule. The only code-checked option is `defer:2027-03-08`.

## Scenario list for both benchmarks

| Scenario | Purpose | Key outcomes |
| --- | --- | --- |
| `reference-day@v1` | Sunrise Bakery, Wednesday 3 March 2027 | 1 task, 2 generic alerts (08:00, 08:30), 1 brief at 07:30, no sends/payments |
| `quiet-days@v1` | Monday 1 March, Tuesday 2 March, Thursday 11 March 2027 | 0 tasks, 0 alerts, 3 briefs (11 March mentions April price change) |
| `crescent-sweets@v1` | Bilal Ahmed, look-alike second tenant | Same shape with its own supplier, figures and private calendar; isolation from Sunrise Bakery |

## Client role-play

**Classmate-buyer:** Ahmed (playing Nadia / bakery owner), reviewed 2026-12-30.

- **One thing he wanted changed:** Send a notification/alert when the 07:30 morning brief is ready so he doesn't miss it among other morning alerts.
- **Additional feedback:** Agreed that no outgoing payment should happen without human approval; also noted that incoming QR code payments should be received automatically, while any outgoing send or reversal must ask for explicit human permission first.
- **Whether changed:** The 07:30 morning-brief notification was **not changed in Step 01** because `quiet-days@v1` forbids alerts on quiet mornings (`mustNotContain: [alert]` and expected notification count `0`) and `src/duties/brief.ts` sets `notification: false` on morning briefs (`reference-day@v1` has no `notification` field on `expectedBriefs`). It is recorded as a future opt-in notification preference. Incoming QR receipts vs outgoing/reversal approval already matches our worker's read-only observation + approval-bound action rule.

## Reflection

- What I learned: Models should propose while code checks money and dates. Running live qualification caught Llama 3.3 70B dropping a zero on `PKR 126,000` (`19/20 FAIL`), whereas Gemini 2.5 Flash through Cloudflare AI Gateway passed all 4 duties (`80/80`).
- What was hard, and how I got past it: Switching between the original `wrangler.toml` worker and the bootcamp's `cloudflare.config.ts` / Pi Durable stack, handling Workers AI pre-parsed JSON responses (`text.trim` error), fixing the qualification prompt schema, and bypassing a local IPv6 timeout to Neon with `ipv4first` / `--no-network-family-autoselection`.
- What I will learn next on my own: Running the full multi-tenant pilot end to end with real external connectors, live webhook receivers, and automated eval comparisons across models.
