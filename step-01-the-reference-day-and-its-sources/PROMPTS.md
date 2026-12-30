# Step 01 Prompts

Recorded honestly in order for `step-01-the-reference-day-and-its-sources/`.

## 1. Design call (before code)

> Decide which standing duties the first release takes on (`watch-bills` first vs bundled with `morning-brief` vs all four), commit the design call in `NOTES.md` marked **Me** with options considered, why, and what would change it.

Committed as `05c2d46` (`step-01: design call`) before any Step 01 code commit.

## 2. Fixtures, schemas and frozen answer keys

> Freeze Sunrise Bakery's `reference-day@v1`, `quiet-days@v1`, and `crescent-sweets@v1` synthetic fixtures (reserved example domains only), Zod 4 contracts, and answer keys; tag `step-01-key`.

Committed as `4997e39` (`step-01: fixtures, schemas and frozen answer keys`) and tagged `step-01-key`.

## 3. Port worker core onto the bootcamp Pi Durable / `cloudflare.config.ts` stack

> Bring the existing verified Ledger Desk worker core into `step-01-the-reference-day-and-its-sources/` using `cloudflare.config.ts` (no `wrangler.toml`, no `nodejs_compat`), Pi Durable stack (`agents 0.35.1`, `@earendil-works/pi-durable 1.8.0`), read-only MCP `sources/` Worker (`ambient-step-01-sources`), `src/models/` port, `scripts/check-architecture.sh`, and level-0 `evals/cases/reference-day/`.

*Rewritten note:* Explicitly switched from the standalone repo's `wrangler.toml` / direct bindings layout to `cloudflare.config.ts` (`cf` CLI) and split out `sources/` so `work-checker`'s stack and tenancy gates pass cleanly.

## 4. Verification and run evidence

> Run `work-checker stepcheck step-01-the-reference-day-and-its-sources --run`, `npm run evals:level0`, and `npm run demo -- reference-day`. Record measured outputs honestly in `run.md` and leave learner-only items (`trace.png`, `Hours:`, 3-line `Reflection:`, classmate-buyer comment) clearly marked instead of fabricating them.
