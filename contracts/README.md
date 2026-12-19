# Davy Lamp contracts

Foundry project for the Davy Lamp canary, its curve verifiers, and its mirrors on L2.

Status: `DavyLamp` written and tested, with the drand beacon verified on-chain; relay and mirror for
Arbitrum One and Robinhood Chain written and tested; integrator guard with an example vault. Not audited,
not deployed. Still to come: the relay keeper and the OP Stack mirror for Base.

## Layout

| Path | Contents |
|---|---|
| `src/DavyLamp.sol` | Rungs, sender-bound commit-reveal, bounties, `threatLevel` and `warningLevel` |
| `src/interfaces/IDavyLampSignal.sol` | The three values integrators read, on Ethereum and on every mirror |
| `src/interfaces/IDavyLamp.sol` | The lamp's full interface and events |
| `src/relay/DavyLampArbitrumRelay.sol` | Ethereum side: sends the lamp's levels to one L2 by retryable ticket |
| `src/mirrors/DavyLampMirror.sol` | L2 side: accepts updates only from the relay's alias |
| `src/interfaces/IDavyLampMirror.sol` | The signal plus `observedAt` and `isFresh`, as served on an L2 |
| `src/guard/DavyGuard.sol` | Base contract for integrators: `whenThreatBelow`, `whenThreatAtLeast`, freshness |
| `src/integrations/safe/DavySafeGuard.sol` | Safe transaction guard: at threat level 1, owner-signed transactions may only queue into a timelock |
| `src/examples/GuardedVault.sol` | Example only: a vault that switches to a hash-based exit when the lamp trips |
| `src/training/DavyTrainingGround.sol` | Solvable rungs from 16 to 96 bits for testing tools; no bounty and no effect on any level |
| `src/lib/PointDerivation.sol` | Checks that each target point is derived from the public beacon |
| `src/lib/DrandQuicknet.sol` | Verifies a drand quicknet round on-chain (EIP-2537) and returns its randomness |
| `src/verifiers/` | `KoblitzMul` (a = 0 curves in Solidity) and `Secp256k1Ecrecover` |
| `script/derive-points.ts` | Independent TypeScript derivation of the target points |
| `script/gen-training-curves.ts` | The training curves, fixed by a public rule, and `test/training/TrainingVectors.sol` |
| `script/training-config.ts`, `script/DeployTraining.s.sol` | Freeze and deploy the training ground |
| `script/training-claim.ts` | Read the training ground, print the solver command for a rung, claim a rung |
| `../solver/` | Reference solver for training rungs: parallel Pollard rho in Rust |
| `../verifier/` | Third derivation, in Rust, with its own BLS library and square roots; checked in CI |
| `script/drand-vectors.ts` | drand test vectors checked with @noble/curves |
| `script/gen_bench_vectors.py` | Curve parameter checks and benchmark vectors |
| `test/lamp/` | Unit, derivation and invariant tests of the lamp |
| `test/training/` | Training ground tests: order and size checks, claims, derivation |
| `test/guard/` | Guard and example vault tests |
| `test/integrations/` | Safe guard tests on Safe v1.4.1 built from source, and on the canonical deployment by fork |
| `test/relay/` | Relay and mirror tests, plus an optional fork test against the real Inboxes |
| `test/bench/` | Gas benchmarks of the verifiers |

Planned: an OP Stack mirror for Base, deployment scripts through CreateX.

## Using the guard

A step-by-step quickstart with a live demo is on the site at `/integrate`; the code it shows is kept compiling
and passing in `test/guard/QuickstartSnippet.t.sol`. The example `GuardedVault` runs on Arbitrum Sepolia and
Robinhood Chain testnet at `0xA66D7FF0ffb0504905eeEcA48Ff1Fb06E19f16D8` (CreateX, `script/DeployExampleVault.s.sol`;
verified on Arbiscan), reading the copy with a 14-day `maxAge`. Testnet demo only.

```solidity
contract MyVault is DavyGuard {
    // Ethereum: the lamp, no age check. L2: the mirror and a max age, e.g. 14 days.
    constructor(IDavyLampSignal signal, uint256 maxAge) DavyGuard(signal, maxAge) {}

    function withdraw(uint256 amount) external whenThreatBelow(1) { ... }
}
```

`whenThreatBelow(limit)` reverts once `threatLevel() >= limit`, and on an L2 also when the mirror's last
Ethereum observation is older than `maxAge`. Everything fails closed: a stale mirror, a signal without code,
or a max age set against the lamp (which has no `isFresh`). `whenThreatAtLeast(level)` opens a path only
after a trip and needs no age check, because levels never go down. `warningLevel` is deliberately not
offered: its rungs can be reached classically.

`GuardedVault` shows the intended pattern: ordinary ECDSA-authorised withdrawals stop at threat level 1,
and users exit by revealing a hash preimage committed at deposit time, which pays only to the destination
they committed to.

## How the levels reach an L2

Anyone can call `relay` on Ethereum and pay the L2 fees. The relay reads the lamp itself, so the caller
picks only fees, never content, and sends `update(threat, warning, lastChange, observedAt)` through the
chain's own Inbox as a retryable ticket. On L2 the call arrives from the relay's address plus
`0x1111000000000000000000000000000000001111`, and the mirror accepts no other sender. There is no owner
and no off-chain signer: the mirror is exactly as trustworthy as the rollup's own messaging.

Tickets can arrive late, out of order or not at all until someone redeems them. Every field only moves
forward, so an old ticket can never lower a level. A mirror that nobody relays to keeps its last levels;
`isFresh(maxAge)` lets an integrator require that the levels were read on Ethereum recently.

| Chain | Ethereum Inbox |
|---|---|
| Arbitrum One | `0x4Dbd4fc535Ac27206064B68FfCf827b0A60BAB3f` |
| Robinhood Chain | `0x1A07cc4BD17E0118BdB54D70990D2158AbAD7a2D` |

Both were checked on-chain: Inbox, Bridge and Rollup point at each other, the Inbox is allowed by the
Bridge and not paused. Deployment order for each chain: predict the mirror's L2 address (deployer nonce
or CREATE2), deploy the relay on Ethereum at a CREATE2 address computed with that mirror address, then
deploy the mirror on L2 with the relay's address.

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

## The training ground

`DavyTrainingGround` holds the solvable rungs of the ladder: eleven curves from 16 to 96 bits, a public
exercise for anyone testing a discrete-log tool, with a leaderboard read from `RungSolved` events. It is a
separate contract on purpose. The lamp keeps only its Warning and Armed tiers, so a training claim cannot
raise any level by construction, and the training ground rejects any curve above 96 bits, below the lamp's
Warning tier.

| Rung | Bits | Work for rho (group operations) | With `davy-solve` on a laptop |
|---|---|---|---|
| 0 to 3 | 16, 24, 32, 40 | up to 2^20 | instant |
| 4 | 48 | 2^24 | under a second |
| 5 | 56 | 2^28 | about 20 seconds |
| 6 | 64 | 2^32 | minutes |
| 7 to 10 | 72, 80, 88, 96 | 2^36 to 2^48 | beyond the reference solver; bring your own |

**Curves, by rule.** `script/gen-training-curves.ts` takes, for each size, the largest prime p below 2^b with
p = 7 (mod 12), and the smallest c >= 1 for which y^2 = x^3 + c has a prime order n that is not p and has an
embedding degree above 20; G is the point with the smallest x and an even y. The group order comes from
complex multiplication (these curves have j = 0, so the six possible orders follow from p = x^2 + 3y^2), which
is instant at any size. Nobody chooses a curve, so nobody can plant a weak one.

**Targets, from the beacon.** Each target point is derived as for the lamp, under the tag
`davy.training.point.v1`, from a drand round the constructor verifies, and checked by `PointDerivation`.

**Checks in the constructor.** Points on the curve, `bits` equal to the size of p and at most 96, n inside the
Hasse interval around p + 1 (so it is the whole group order and cannot be shrunk to make a rung easier or
grown so the true key is refused), n * G and n * Q at infinity, and n != p. That n is prime and the embedding
degree is large are checked by the generator and, independently, by `davy-verify check-training`.

**Claims.** The same sender-bound commit-reveal as the lamp: commit to
`keccak256(abi.encode(chainId, ground, rungId, k, solver, salt))`, reveal at least one block later and within
about seven days. A copied commitment or a key read from the mempool is useless to anyone but the solver.

**Storage.** Each rung takes four storage slots (values are below 2^97). Sepolia prices a new slot at about
111,000 gas and code at about 1,540 gas a byte (measured with `eth_estimateGas`, 2026-12-18), so the
deployment there used 12.84 million gas; on mainnet pricing it is about 2 million.

**On Sepolia** since 2026-12-18 at
[`0x9A266670Ab1C58f0BB7Ea9B94AeA1D839cD5A1AB`](https://sepolia.etherscan.io/address/0x9A266670Ab1C58f0BB7Ea9B94AeA1D839cD5A1AB)
(source verified), from drand quicknet round 34924034, inputs in `deployments/training.testnet.json`. Rung 4
(48 bits) was solved by our deployer with `davy-solve` in under a second and claimed through `training-claim.ts`
to test the whole path; the other ten are open.

Solve and claim a rung:

```sh
bun script/training-claim.ts status
bun script/training-claim.ts params 4           # prints a davy-solve command
cargo run --release --manifest-path ../solver/Cargo.toml -- --p 0x... --n 0x... ...
TRAINING_PRIVATE_KEY=0x... bun script/training-claim.ts claim 4 <key>
```

`claim` checks the key locally first, so a wrong key costs no gas.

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
| `relay` on Ethereum, real Inbox (fork) | about 93,000 |
| Mirror `update` on L2 | about 36,000 |
| `DavySafeGuard` check, below threat / at threat (queue allowed) | about 14,000 / 30,000 |

## Safe integration

Most admin power the Index finds sits in Safes owned by keys whose public keys are already on-chain.
`DavySafeGuard` is a Safe transaction guard for such a Safe. Below the threat limit it does nothing. At or
above it (usually level 1), or while an L2 mirror is stale, the only owner-signed transaction it accepts is a
plain call that queues a transaction into the Safe's Delay modifier (Zodiac Delay interface). Everything
else reverts, including removing the guard or changing owners or modules directly. A forged transaction then
waits out the cooldown, during which whoever the Safe trusts (a post-quantum signer module, a council) can
skip it on the Delay. Module transactions bypass guards in Safe, so the Delay and post-quantum modules keep
working, and removing the guard goes through the cooldown too.

Setup for an existing Safe: deploy a Delay with a cooldown of at least the guard's `MIN_COOLDOWN`, enable it
as a module on the Safe, enable the Safe as a module on the Delay, deploy `DavySafeGuard` for that Safe and
Delay, and call `setGuard`. Tested with Safe v1.4.1 compiled from source and, by fork, with the canonical
singleton `0x41675C09…7461a` and factory `0x4e1DCf7A…20ec67` on Ethereum. Safe 1.4.1 runs out of stack under
via-IR, so `foundry.toml` compiles `lib/safe-smart-account` with the legacy code generator; tests deploy it
from its artifact instead of importing it.

## Static analysis

CI fails on any `forge lint` warning in `src/` (forge 1.10.1, pinned) and on any Slither finding
(`slither.config.json`, Slither 0.11.6). `forge lint` skips `require-revert-in-loop`, since the loops that
revert are validation loops. Every other accepted lint is disabled on its line with a reason. For Slither, two
detectors are off for the whole project: `naming-convention` (immutables use UPPER_CASE) and
`low-level-calls` (ETH is sent with `call` on purpose). Every other accepted finding is marked in the source
next to the line, with its reason:

| Finding | Where | Why it is accepted |
|---|---|---|
| `reentrancy-benign` | `DavyLamp.reveal` | Writing `owed` after a failed transfer is the pull fallback itself; the rung is already tripped |
| `reentrancy-events` | `DavyLampArbitrumRelay.relay` | The ticket id exists only after the Inbox call; the Inbox is the rollup's own contract |
| `timestamp` | `DavyLampMirror.isFresh` | Freshness is measured in days; seconds of drift do not matter |
| `dead-code` | `DavyGuard._threatBelow` | Internal API offered to integrators |

Aderyn was planned as a second analyzer but was retired by Cyfrin in November 2026 (repository archived,
binaries withdrawn), so it is not used.

### Symbolic tests (Halmos)

`test/symbolic/Symbolic.t.sol` proves properties for every input, not a sample (Halmos 0.3.3, in CI). The
`check_` functions are skipped by `forge test`.

| Property | Holds for |
|---|---|
| Only the relay's alias can update the mirror | every caller and every value |
| After two deliveries in either order, each mirror field is the larger value | every pair of updates |
| `isFresh` never reverts, and means observed at least once and at most `maxAge` ago | every observation time, age and clock |
| `whenThreatBelow` passes exactly when the signal is fresh (or the check is off) and below the limit; `_threatBelow` agrees | every level, limit and freshness |
| `whenThreatAtLeast` ignores freshness | every level |
| The warning level never changes the guard's answer | every pair of warning levels |
| `DavySafeGuard` allows a transaction exactly when it comes from its Safe and the lamp is calm, or it only queues into an enabled Delay with a long enough cooldown | every target, value, operation, level and cooldown; calldata of 0, 3, 4, 36 and 100 bytes |
| A relay ticket goes to the mirror, refunds the caller, and carries the lamp's levels and the current time | every caller, level and fee |

Halmos found one bug: `isFresh` computed `observedAt + maxAge`, which overflowed and reverted for a `maxAge`
near `2^256`. It now compares the age instead; `test_isFreshNeverReverts` keeps it fixed. Removing the
Safe guard's `value != 0` check, or the mirror's maximum on the warning level, makes the matching check fail.
The lamp itself is not covered: its curve arithmetic is beyond what a symbolic run finishes, and its
invariants are fuzzed instead (`test/lamp/DavyLampInvariant.t.sol`).

## Deploying

Every contract is created through [CreateX](https://github.com/pcaversaccio/createx) CREATE3 with a salt bound
to the deployer, so addresses are known before anything is sent, are the same on every chain, and only the
deployer can take them. The mirror has one address on every L2; each L2 has its own relay on Ethereum.

1. **Freeze the inputs.** `bun script/deploy-config.ts testnet --round <n> --deployer <address>` fetches
   drand quicknet round `n`, checks its signature, derives the four target points for the Ethereum chain id,
   predicts every address and writes `deployments/testnet.json` and `../keeper/deployments/testnet.json`.
   Announce the round in advance and publish the file before deploying; anyone can recompute it.
2. **Ethereum first:** `DAVY_NETWORK=testnet forge script script/Deploy.s.sol --rpc-url sepolia --account
   <keystore> --gas-estimate-multiplier 110 --broadcast` deploys the lamp and the relays.
3. **Then each L2**, same command with that L2's RPC: deploys its mirror. Arbitrum-family targets get
   `DavyLampMirror`, OP Stack targets (Base) `DavyLampOpMirror`, chosen by each target's `kind` in the file;
   the mirror's address is the same on every L2.

Each step checks that the deployed address equals the predicted one and reverts in simulation otherwise.
Reruns skip what exists after checking it matches the file.

4. **Verify the source:** `bun script/verify.ts` verifies every contract the deploy scripts created, on each
   chain's explorer, from the broadcast records in `broadcast/`. It recovers the constructor arguments from the
   deploy transactions, so there is nothing to type in. Etherscan chains need `ETHERSCAN_API_KEY` (one v2 key
   covers them all); Blockscout chains need nothing. `--check` only reports. An Etherscan "similar match" counts
   as unverified, because it shows another contract's constructor arguments.

| Network | L2 | Delayed Inbox (verified: `bridge().rollup().chainId()`) or OP Stack messenger (verified both ways: `OTHER_MESSENGER()`) |
|---|---|---|
| Sepolia | Arbitrum Sepolia (421614) | `0xaAe29B0366299461418F5324a79Afc425BE5ae21` |
| Sepolia | Robinhood Chain testnet (46630) | `0xF2939afA86F6f933A3CE17fCAB007907B6b0B7a4` |
| Sepolia | Base Sepolia (84532), OP Stack | `L1CrossDomainMessenger` `0xC34855F4De64F1840e5686e64278da901e261f20` |
| Ethereum | Arbitrum One (42161) | `0x4Dbd4fc535Ac27206064B68FfCf827b0A60BAB3f` |
| Ethereum | Robinhood Chain (4663) | `0x1A07cc4BD17E0118BdB54D70990D2158AbAD7a2D` |
| Ethereum | Base (8453), OP Stack | `L1CrossDomainMessenger` `0x866E82a600A1414e583f7F13623F1aC5d58b0Afa` |

**Dry run.** `SEPOLIA_RPC_URL=... forge test --match-contract DeployDryRun` forks Sepolia, Arbitrum Sepolia
and Robinhood Chain testnet, deploys everything at the predicted addresses through the real CreateX, sends a
real retryable ticket through each real Inbox, and delivers it to each mirror from the relay's alias. Its
inputs, `deployments/testnet.dry-run.json`, use a stand-in deployer and a past round.

**Gas.** Measured by sending the transactions on an anvil fork (2026-12-16):

| Transaction | Ethereum mainnet | Sepolia |
|---|---|---|
| Lamp | about 2.4 million | 11.5 million |
| Relay, each | about 0.47 million | 2.7 million |
| Mirror, each L2 | | about 0.33 million |

Sepolia already prices contract creation several times higher than mainnet does. Under that pricing the
lamp needs about 12 million gas against the 16,777,216 a transaction may use (EIP-7825), so keep
`--gas-estimate-multiplier` at 110; the default 130 would exceed the cap and nodes would refuse the
transaction. `forge test` numbers use the local Prague schedule and are lower.

**Training ground.** `bun script/training-config.ts testnet --round <n> --deployer <address>` writes
`deployments/training.testnet.json`; `DAVY_NETWORK=testnet forge script script/DeployTraining.s.sol --rpc-url
sepolia --account <keystore> --gas-estimate-multiplier 110 --broadcast` deploys it at the predicted address.
Check the file with `davy-verify derive-training <round> <signature> 11155111 script/training-curves.json`.

## Commands

```sh
forge build
forge test
FOUNDRY_PROFILE=ci forge test        # heavier fuzz and invariant runs
bun script/derive-points.ts --test   # regenerate test/lamp/DerivedPoints.sol
bun script/derive-points.ts <beacon> <chain-id>   # points for a deployment, as JSON
bun script/drand-vectors.ts          # regenerate test/lamp/DrandVectors.sol (offline)
bun script/gen-training-curves.ts --test   # regenerate the training curves and test/training/TrainingVectors.sol
ETH_RPC_URL=... forge test --match-contract ForkTest   # relay against the real Inboxes
forge lint src -D warnings
slither .                            # pip install slither-analyzer==0.11.6
SEPOLIA_RPC_URL=... forge test --match-contract DeployDryRun   # testnet deployment dry run on forks
halmos --match-contract SymbolicTest --default-bytes-lengths 0,3,4,36,100   # pip install halmos==0.3.3
```

RPC URLs come from environment variables named in `foundry.toml` (see `../.env.example`).
