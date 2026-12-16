# Davy Lamp contracts

Foundry project for the Davy Lamp canary, its curve verifiers and, later, the L2 mirrors.

Status: `DavyLamp` written and tested, with the drand beacon verified on-chain. Not audited, not deployed.
Still to come: the L1 relay and L2 mirrors, and the integrator guard.

## Layout

| Path | Contents |
|---|---|
| `src/DavyLamp.sol` | Rungs, sender-bound commit-reveal, bounties, `threatLevel` and `warningLevel` |
| `src/interfaces/IDavyLamp.sol` | Read interface and events for integrators |
| `src/lib/PointDerivation.sol` | Checks that each target point is derived from the public beacon |
| `src/lib/DrandQuicknet.sol` | Verifies a drand quicknet round on-chain (EIP-2537) and returns its randomness |
| `src/verifiers/` | `KoblitzMul` (a = 0 curves in Solidity) and `Secp256k1Ecrecover` |
| `script/derive-points.ts` | Independent TypeScript derivation of the target points |
| `script/drand-vectors.ts` | drand test vectors checked with @noble/curves |
| `script/gen_bench_vectors.py` | Curve parameter checks and benchmark vectors |
| `test/lamp/` | Unit, derivation and invariant tests of the lamp |
| `test/bench/` | Gas benchmarks of the verifiers |

Planned: `src/mirrors/` (Arbitrum-family and OP Stack), `src/guard/` (integrator guard), deployment scripts
through CreateX.

## Where the beacon comes from

The constructor takes a drand quicknet round and its signature, and verifies the signature against
quicknet's public key with the EIP-2537 precompiles: RFC 9380 hash to G1, then the pairing check. The
randomness is `sha256` of the compressed signature, computed on-chain, exactly as drand defines it. The
deployer announces the round before it is produced, so nobody, the deployer included, can choose the seed.

## How a target point is made

```
seed = keccak256(abi.encode(keccak256("davy.lamp.point.v1"), chainId, rungId, beacon))
x_i  = uint256(keccak256(abi.encode(seed, i))) mod p
```

The point uses the first `i` for which `x_i^3 + b` is a non-zero square, and the even root `y`. The
deployer supplies `(i, x, y)`; the constructor checks the curve equation, the parity, and that every
earlier candidate failed, using Euler's criterion through the modexp precompile. It never takes a square
root itself. `script/derive-points.ts` computes the same points independently, and CI fails if its output
and the Solidity check ever disagree.

## Gas

Measured by the tests (`forge test --mt test_gas -vv`):

| Operation | Gas |
|---|---|
| Deploy with the four armed rungs, beacon verification included | about 1,963,000 |
| drand quicknet verification alone | about 164,000 |
| Reveal, 160-bit rung | about 335,000 |
| Reveal, 192-bit rung | about 329,000 |
| Reveal, 224-bit rung | about 375,000 |
| Reveal, 256-bit rung (`ecrecover`) | about 46,000 |

## Commands

```sh
forge build
forge test
FOUNDRY_PROFILE=ci forge test        # heavier fuzz and invariant runs
bun script/derive-points.ts --test   # regenerate test/lamp/DerivedPoints.sol
bun script/derive-points.ts <beacon> <chain-id>   # points for a deployment, as JSON
bun script/drand-vectors.ts          # regenerate test/lamp/DrandVectors.sol (offline)
```

RPC URLs come from environment variables named in `foundry.toml` (see `../.env.example`).
