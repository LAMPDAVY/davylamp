# Davy

Davy is quantum-risk infrastructure for EVM chains, named after the Davy lamp: the miner's safety lamp that replaced the canary because its flame showed how dangerous the air was, in degrees, instead of only alive or dead.

- **Davy Lamp**: a tiered quantum canary. On-chain bounties on elliptic-curve keys of growing size (160, 192, 224 and 256 bits) whose private keys nobody knows. A valid proof of a broken key pays the bounty and raises a public `threatLevel` that other contracts can read, mirrored to L2s over canonical messaging.
- **Davy Index**: a quantum readiness rating built from live on-chain evidence: who holds admin, upgrade and mint powers, whether their public keys are already exposed, and through which multisigs and timelocks.

Status: early development. Nothing is deployed to mainnet. Contracts are unaudited.

## Repository layout

| Path | Contents |
|---|---|
| `contracts/` | Foundry project for Davy Lamp: curve verifiers and benchmarks so far |
| `index/` | Davy Index scanner (TypeScript, viem) |
| `site/` | Cloudflare Worker for the website (placeholder) |
| `scripts/ci.sh` | Runs the CI checks locally |

## Setup

```sh
git clone --recursive https://github.com/pacong12/davylamp.git
cd davylamp
bun install
cp .env.example .env   # optional: your own RPC URLs
```

## Commands

```sh
bun run ci                       # every CI check, locally
bun run contracts:test           # Foundry tests, including curve gas benchmarks
bun run --cwd index scan         # scan the configured targets
bun run --cwd index scan 0x...   # resolve who controls one address on Ethereum
```

## Curve verification cost

Measured by `contracts/test/bench/CurveBench.t.sol` (solc 0.8.30, via-IR):

| Curve | Gas per verification |
|---|---|
| secp160k1 | 259,650 |
| secp192k1 | 283,727 |
| secp224k1 | 330,114 |
| secp256k1 (`ecrecover` trick) | 8,965 |

## License

MIT
