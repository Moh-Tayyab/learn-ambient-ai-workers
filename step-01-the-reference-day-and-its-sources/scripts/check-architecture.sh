#!/usr/bin/env bash
# Rail 2: only src/models/ talks to a model provider.
# Runs the TypeScript architecture check; `--extra-file` lets tests prove the rule catches
# single- and double-quoted imports, dynamic import() and require() outside src/models/.
set -euo pipefail
cd "$(dirname "$0")/.."
exec node scripts/check-architecture.ts "$@"
