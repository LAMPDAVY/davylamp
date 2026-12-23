# Davy

Davy is quantum-risk infrastructure for EVM chains, named after the Davy lamp: the miner's safety lamp that replaced the canary because its flame showed how dangerous the air was, in degrees, instead of only alive or dead.

- **Davy Lamp**: a tiered quantum canary. On-chain bounties on elliptic-curve keys of growing size (160, 192, 224 and 256 bits) whose private keys nobody knows. A valid proof of a broken key pays the bounty and raises a public `threatLevel` that other contracts can read, mirrored to L2s over canonical messaging.
- **Davy Index**: a quantum readiness rating built from live on-chain evidence: who holds admin, upgrade and mint powers, whether their public keys are already exposed, and through which multisigs and timelocks.

Status: early development. Nothing is deployed to mainnet. Contracts are unaudited.

The design is described in the whitepaper, [`site/public/whitepaper.html`](site/public/whitepaper.html), served at `/whitepaper` on the site.

## Repository layout

| Path | Contents |
|---|---|
| `contracts/` | Foundry project: the lamp, drand verification, L2 relay and mirror, integrator guard |
| `index/` | Davy Index scanner (TypeScript, viem) |
| `keeper/` | Relay keeper: Cloudflare Worker cron, Telegram bot and a public relay script |
| `verifier/` | Independent Rust check of the beacon, the target points and the training curves |
| `solver/` | Reference solver for the training ground's rungs (Pollard rho, Rust, no dependencies) |
| `site/` | The site at https://davylamp.pages.dev (Cloudflare Pages): landing page, whitepaper, try-the-testnet and integrator pages, plus a small API (`src/worker.ts`, D1) for the waitlist, the contact form, the relay check and the keeper status. The old workers.dev address redirects there (`src/redirect.ts`) |
| `audit/` | Audit package: scope with line counts, trust model, invariants and their tests, known issues, freeze checklist |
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
bun run keeper:status            # lamp and mirror levels (see keeper/README.md)
bun run --cwd index scan                 # scan the 20 targets of universe v0
bun run --cwd index scan usdc-base       # scan one target
bun run --cwd index scan 0x...           # resolve who controls one address on Ethereum
bun run --cwd index scan robinhood:0x... # same on arbitrum, base or robinhood
bun run --cwd index scan assess          # re-grade saved results on both axes, no network
```

The resolver follows getters, proxy admin slots, Safe and legacy multisig signers, OpenZeppelin and
Compound timelocks, AccessControl role members, ds-auth authorities and L1-to-L2 address aliases, then
checks every key it reaches for an on-chain signature on all four chains. Role members of AccessControl
contracts come from `RoleGranted` logs where the RPC serves them; free public Ethereum endpoints do not,
so set `ETH_RPC_URL` to an archive endpoint and `ETH_RPC_URL_LOG_RANGE` to its block range for complete
results there.

Every role is graded on two axes (`index/src/assess.ts`). **Exposure**: can keys that have already revealed
their public key exercise it, counting multisig thresholds? **Signature dependence**: how fast can ECDSA
signatures alone exercise it: instantly, after a delay under 48 hours, after a longer delay, or not at all
(token governance, renounced)? Unresolved parts of a tree are graded as the worst case and marked with `?`.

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
