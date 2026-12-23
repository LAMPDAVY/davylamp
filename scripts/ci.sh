#!/usr/bin/env bash
# Runs the same checks as .github/workflows/ci.yml, locally.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.bun/bin:$HOME/.foundry/bin:$PATH"

echo "== typescript"
bun install --frozen-lockfile
bun run --cwd index typecheck
bun run --cwd contracts typecheck
bun run --cwd keeper typecheck
bun run --cwd index test
bun run --cwd keeper test
(cd site && bun scripts/build-pages.ts > /dev/null && bunx wrangler deploy --dry-run > /dev/null)
(cd keeper && bunx wrangler deploy --dry-run > /dev/null)

echo "== contracts"
git submodule update --init --recursive
cd contracts
forge fmt --check
forge build --sizes > /dev/null
forge lint src -D warnings > /dev/null
FOUNDRY_PROFILE=ci forge test
bun run --cwd ../keeper test:e2e
python3 -I script/gen_bench_vectors.py > /dev/null
git diff --exit-code test/bench/Vectors.sol
bun script/drand-vectors.ts > /dev/null
bun script/derive-points.ts --test > /dev/null
forge fmt test/lamp/DrandVectors.sol
git diff --exit-code test/lamp/DrandVectors.sol
forge fmt test/lamp/DerivedPoints.sol
git diff --exit-code test/lamp/DerivedPoints.sol
bun script/gen-training-curves.ts --test > /dev/null
forge fmt test/training/TrainingVectors.sol
git diff --exit-code script/training-curves.json test/training/TrainingVectors.sol
bun script/scope.ts > /dev/null

echo "== slither"
SLITHER="$(command -v slither || echo "$HOME/.venvs/slither/bin/slither")"
if [ -x "$SLITHER" ]; then
  "$SLITHER" . > /dev/null 2>&1 || { "$SLITHER" . ; exit 1; }
else
  echo "slither not installed locally; CI runs it (pip install slither-analyzer==0.11.6)"
fi
echo "== wake"
WAKE="$(command -v wake || echo "$HOME/.venvs/wake/bin/wake")"
if [ -x "$WAKE" ]; then
  "$WAKE" detect all > "${TMPDIR:-/tmp}/davy-wake.log" 2>&1 || { cat "${TMPDIR:-/tmp}/davy-wake.log"; exit 1; }
else
  echo "wake not installed locally; CI runs it (pip install eth-wake==5.0.0)"
fi
echo "== halmos"
HALMOS="$(command -v halmos || echo "$HOME/.venvs/halmos/bin/halmos")"
if [ -x "$HALMOS" ]; then
  "$HALMOS" --match-contract SymbolicTest --default-bytes-lengths 0,3,4,36,100 > "${TMPDIR:-/tmp}/davy-halmos.log" 2>&1 \
    || { cat "${TMPDIR:-/tmp}/davy-halmos.log"; exit 1; }
else
  echo "halmos not installed locally; CI runs it (pip install halmos==0.3.3)"
fi
cd ..

echo "== verifier (rust)"
export PATH="$HOME/.cargo/bin:$PATH"
if command -v cargo > /dev/null; then
  (cd verifier && cargo fmt --check && cargo clippy --release --all-targets --locked -q -- -D warnings \
    && cargo test --release --locked -q > /dev/null \
    && cargo run --release --locked -q -- check-test ../contracts/test/lamp/DrandVectors.sol ../contracts/test/lamp/DerivedPoints.sol \
    && cargo run --release --locked -q -- check-training ../contracts/test/lamp/DrandVectors.sol ../contracts/test/training/TrainingVectors.sol)
  (cd solver && cargo fmt --check && cargo clippy --release --all-targets --locked -q -- -D warnings \
    && cargo test --release --locked -q > /dev/null)
else
  echo "cargo not installed locally; CI runs the verifier"
fi
echo "== all checks passed"
