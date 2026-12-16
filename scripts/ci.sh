#!/usr/bin/env bash
# Runs the same checks as .github/workflows/ci.yml, locally.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.bun/bin:$HOME/.foundry/bin:$PATH"

echo "== typescript"
bun install --frozen-lockfile
bun run --cwd index typecheck
bun run --cwd contracts typecheck
bun run --cwd index test
(cd site && bunx wrangler deploy --dry-run > /dev/null)

echo "== contracts"
git submodule update --init --recursive
cd contracts
forge fmt --check
forge build --sizes > /dev/null
FOUNDRY_PROFILE=ci forge test
python3 -I script/gen_bench_vectors.py > /dev/null
git diff --exit-code test/bench/Vectors.sol
bun script/drand-vectors.ts > /dev/null
bun script/derive-points.ts --test > /dev/null
forge fmt test/lamp/DrandVectors.sol
git diff --exit-code test/lamp/DrandVectors.sol
forge fmt test/lamp/DerivedPoints.sol
git diff --exit-code test/lamp/DerivedPoints.sol
echo "== all checks passed"
