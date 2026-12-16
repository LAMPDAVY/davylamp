# davy-verify

A third, independent implementation of the Davy Lamp's beacon check and target-point derivation, next to the
Solidity check in the constructor (`contracts/src/lib/PointDerivation.sol`, `DrandQuicknet.sol`) and the
TypeScript derivation (`contracts/script/derive-points.ts`). Anyone can run it before trusting a deployed
lamp.

It shares no cryptographic code with the other two:

| Step | Solidity | TypeScript | Rust (this crate) |
|---|---|---|---|
| drand BLS signature | EIP-2537 precompiles | @noble/curves | blst |
| Square root mod p | none (checks the root it is given) | Tonelli-Shanks | closed formulas: `a^((p+1)/4)`, and Atkin's for secp224k1 (p = 5 mod 8) |
| Curve constants | trusted | trusted | checked: p and n prime, G on the curve, n * G = infinity |

## Use

```sh
cargo run --release -- derive <round> <compressed-signature-hex> <chain-id>
cargo run --release -- check-test ../contracts/test/lamp/DrandVectors.sol ../contracts/test/lamp/DerivedPoints.sol
```

`derive` verifies a drand quicknet round against quicknet's public key and prints the four armed-rung points
for the chain as JSON, in the same shape as `derive-points.ts`. Take the round and signature from drand's
API (`https://api.drand.sh/52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971/public/<round>`)
and compare the output with the deployed lamp's `rung(i)` values.

`check-test` runs in CI: it verifies every round in the Foundry test vectors and re-derives the points the
tests use, failing on any difference.
