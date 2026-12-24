# Davy audit package

For auditors quoting or reviewing Davy. Everything here is public; the repository is the whole context.

- **What Davy is:** an on-chain quantum canary. Bounties sit on public points of four elliptic curves (160 to
  256 bits). The points are derived from a drand beacon that the constructor verifies, so nobody knows their
  private keys. Whoever reveals one, through a sender-bound commit-reveal, raises a threat level that only
  rises and takes the bounty in the same transaction. Copies of the level on Arbitrum-family and OP Stack rollups receive
  it through their own messaging (retryable tickets, the OP Stack messenger), and contracts gate functions on it
  with a small guard.
- **Read first:** the [whitepaper](https://davylamp.pages.dev/whitepaper) (design and reasoning),
  [contracts/README.md](../contracts/README.md) (layout, deployment, commands).
- **Testnet:** live on Sepolia since 2026-12-17, with copies on Arbitrum Sepolia and Robinhood Chain testnet.
  Every contract is source-verified; addresses are in [contracts/deployments/testnet.json](../contracts/deployments/testnet.json).
- **Reporting:** privately through GitHub's vulnerability reporting, see [SECURITY.md](../SECURITY.md).
- **Timing:** code freeze 2027-02-06, review window 2027-02-09 to 2027-03-05, fix review before 2027-03-08,
  mainnet from 2027-03-09.

## Scope

Solidity 0.8.30, EVM Prague, via-IR, optimizer 200 runs, Foundry. The mainnet lamp has six rungs: armed
levels 1 to 4 on secp160k1, secp192k1, secp224k1 and secp256k1, and warning levels 1 and 2 on two curves of
112 and 128 bits fixed by a public rule (`script/gen-training-curves.ts`; the reasoning is in the whitepaper,
section The lamp). nSLOC counts non-blank, non-comment lines.
The freeze commit will be named here; until then, `main`.

| File | nSLOC | What it does |
|---|---:|---|
| `src/DavyLamp.sol` | 199 | Rungs, funding, commit-reveal, verification dispatch, levels, payout and the `owed` fallback; the order check of warning curves. No owner, no upgrade, no pause. |
| `src/lib/DavyLevels.sol` | 19 | The level rule as a pure function: an armed rung raises only `threatLevel`, a warning rung only `warningLevel`, each to the larger value. Proven for every input by Halmos. |
| `src/verifiers/KoblitzMul.sol` | 71 | `k · G == Q` on `y² = x³ + b` over a prime field: Jacobian double-and-add with mixed addition. |
| `src/verifiers/Secp256k1Ecrecover.sol` | 12 | `k · G == Q` on secp256k1 through `ecrecover` (R = G, h = 0, s = k · Gx mod n). |
| `src/lib/PointDerivation.sol` | 40 | Checks a target point is the try-and-increment hash of the seed: candidate, curve equation, even root, and that every earlier candidate was a non-residue. |
| `src/lib/DrandQuicknet.sol` | 93 | Verifies a drand quicknet signature with the EIP-2537 precompiles (RFC 9380 hash to G1, pairing), compresses it and returns the randomness. |
| `src/relay/DavyLampArbitrumRelay.sol` | 36 | Permissionless: reads the lamp and sends its levels to one mirror as a retryable ticket. |
| `src/mirrors/DavyLampMirrorBase.sol` | 25 | Mirror state shared by every rollup family: every field moves only forward; `isFresh(maxAge)`. |
| `src/mirrors/DavyLampMirror.sol` | 17 | Arbitrum family (Arbitrum One, Robinhood Chain): accepts updates only from the relay's alias. |
| `src/mirrors/DavyLampOpMirror.sol` | 15 | OP Stack (Base): accepts updates only from the L2 messenger predeploy relaying a message from the relay. |
| `src/relay/DavyLampOpRelay.sol` | 30 | Permissionless: reads the lamp and sends its levels to one OP Stack mirror through `L1CrossDomainMessenger`, 120,000 L2 gas. |
| `src/guard/DavyGuard.sol` | 35 | Abstract guard: `whenThreatBelow`, `whenThreatAtLeast`, staleness check, fails closed. |
| `src/integrations/safe/DavySafeGuard.sol` | 62 | Safe transaction guard: at or above a threat level, owner-signed transactions may only queue into a Zodiac Delay. |
| `src/interfaces/IDavyLamp.sol`, `IDavyLampSignal.sol`, `IDavyLampMirror.sol` | 26 | Events, errors and the read interface integrators use. |
| `src/relay/IArbitrumInbox.sol`, `src/relay/ICrossDomainMessenger.sol`, `src/integrations/safe/ISafeInterfaces.sol` | 52 | External interfaces (Arbitrum Inbox, OP Stack messenger, Safe, Zodiac Delay). |
| `script/DavyDeployer.sol` | 157 | Deployment through CreateX CREATE3; every address must equal the one predicted in `deployments/<network>.json`. Optional: in scope if the quote allows. |
| **Total** | **732** (+157) | |

**Out of scope:** `src/token/DavyTeamVesting.sol` (locks the team's $DAVY; the token is kept off the security path and no lamp, relay, mirror or guard reads it), `src/training/DavyTrainingGround.sol` (testnet only, holds no value, cannot touch any level),
`src/examples/GuardedVault.sol` (documentation example), tests, the off-chain keeper, site, index scanner,
Rust verifier and solver. Findings there are welcome but not expected.

**External code trusted, not reviewed:** the EIP-2537, modexp (0x05), sha256 (0x02) and `ecrecover`
precompiles; CreateX at `0xba5E…a5Ed`; the Arbitrum Inbox and bridge of each target rollup; Base's `L1CrossDomainMessenger`, `OptimismPortal` and `L2CrossDomainMessenger`; Safe v1.4.1 and the
Zodiac Delay modifier; drand quicknet's group key.

## Build and test

```sh
cd contracts
forge build
forge test                          # unit, fuzz (1,000 runs), invariant (256 runs x 64 calls)
FOUNDRY_PROFILE=ci forge test       # fuzz 10,000 runs, invariant 1,000 runs
ETH_RPC_URL=<ethereum rpc> BASE_RPC_URL=<base rpc> forge test --match-path 'test/relay/*'   # real Inboxes and Base messengers; skipped without them
halmos --match-contract SymbolicTest --default-bytes-lengths 0,3,4,36,100
slither .                           # config in slither.config.json, fails on pedantic
wake detect all                     # Wake (Ackee), config in wake.toml, any detection fails
cd ../verifier && cargo test        # independent Rust check of points and curves
```

CI ([.github/workflows/ci.yml](../.github/workflows/ci.yml)) runs all of these on every push, plus the
TypeScript point derivation, which must agree with the contract and the Rust verifier.

## Trust model and actors

| Actor | Can | Cannot |
|---|---|---|
| Deployer | Choose the drand round (announced at least 7 days ahead), salts and rung parameters before deployment | Choose a target point: the constructor verifies the beacon and the derivation. Hold any role after deployment: there is none. |
| Funder | Add ETH to an untripped rung | Get it back: funds leave only to that rung's solver |
| Solver | Commit, then reveal `k` at least one block later and up to 50,400 blocks later | Be front-run: the commitment hashes the solver's address and the reveal checks it for `msg.sender` |
| Anyone | Relay the lamp's current levels to a mirror and pay the fees; redeem a stuck ticket on L2 | Choose what is relayed: the relay reads the lamp itself |
| Rollup messaging | Deliver, delay or reorder tickets | Lower a mirror's level or make it look fresher: every field is a running maximum |
| Integrator | Choose the threat limit and the maximum age of a mirror reading | Change the lamp or a mirror |

Assets: the bounties (ETH in the lamp), the integrity of `threatLevel` (other contracts act on it: a false
rise freezes them, a missed rise leaves them open), and the liveness of the copies.

## Invariants and where they are checked

| Property | Where |
|---|---|
| A level never decreases, and an armed rung never moves `warningLevel` nor a warning rung `threatLevel` | `check_levelsRule` (Halmos, every input, on `DavyLevels.next`, the function `_raise` calls), `invariant_levelNeverDecreases` (`test/lamp/DavyLampInvariant.t.sol`, six-rung layout), `test_levelNeverDecreases` |
| `threatLevel` equals the level of the highest tripped armed rung, `warningLevel` that of the highest tripped warning rung | `invariant_levelMatchesTrippedRungs` (six-rung layout) |
| Every wei funded is held by an untripped rung, owed to a solver, or paid out | `invariant_fundsConserved`, with a solver that refuses ETH and withdraws later |
| A rung trips and pays at most once | `test_revert_tripTwice`, `test_reentryOnPayoutGainsNothing` |
| Only the committed sender can reveal, for the committed rung, between 1 and 50,400 blocks later | `test_frontRunnerCannotUseSolversCommitment`, `test_commitmentIsBoundToRung`, `test_revert_revealInSameBlock`, `test_revert_revealAfterExpiry`, `test_revealAtExactTtlWorks` |
| `k` outside `[1, n-1]` never verifies | `test_revert_zeroKey`, `test_revert_keyEqualToOrder` |
| A warning curve's stated order is its group order: in the Hasse interval, not p, and n · G = n · Q = O | `test_revert_warningOrderNotTheGroupOrder`, `test_revert_warningOrderOutsideHasse`, `test_revert_warningAnomalous`, `test_revert_warningOrderOfAnotherCurve`; primality and embedding degree in `verifier/src/training.rs` and `script/gen-training-curves.ts` |
| Warning rungs move only `warningLevel`, on their own curves too | `test_warningCurvesRaiseOnlyWarningLevel` |
| Curve arithmetic agrees with known vectors and with `ecrecover` | `test/bench/CurveBench.t.sol`, `testFuzz_secp256k1_generic_matches_ecrecover` |
| Target points are exactly the hash of the verified beacon for this chain and rung | `test/lamp/PointDerivation.t.sol` (other beacon, other chain, swapped rungs, odd root, skipped candidate, point with a known key) |
| The beacon is quicknet's signature for the round | `test/lamp/DrandQuicknet.t.sol` (real rounds, other round, negated signature, off-curve point, non-zero padding) |
| Warning rungs move only `warningLevel` | `test_warningRungMovesOnlyWarningLevel`, `check_warningLevelIgnored` |
| A mirror accepts only the relay's alias | `check_onlyRelayAlias` (Halmos), `testFuzz_update_rejectsOthers` |
| The OP Stack mirror accepts only the messenger predeploy relaying the relay's message | `check_opOnlyMessengerRelayingTheRelay` (Halmos), `testFuzz_update_rejectsOtherSenders`, `testFuzz_update_rejectsOtherCallers`, `test_fork_baseL2MessengerDelivers` against Base's real L2 messenger |
| Mirror fields are the maxima of all deliveries, in any order | `check_fieldsAreMaxima` (Halmos), `testFuzz_levelsAreMaxOfDeliveries`, `test_outOfOrderDeliveryNeverGoesBack` |
| `isFresh` never reverts and uses the Ethereum observation time | `check_isFresh` (Halmos), `test_isFreshNeverReverts`, `test_freshnessUsesL1ObservationNotL2Arrival` |
| A ticket carries exactly the lamp's state | `check_ticketCarriesLampState` (Halmos), `test_relay_carriesTrippedLevel` |
| The guard fails closed on a stale, missing or reverting signal | `check_whenThreatBelow` (Halmos), `test_signalWithoutCodeFailsClosed`, `test_mirror_neverRelayedIsStale` |
| At threat, a Safe's owners can only queue into the Delay | `check_safeGuardAllowRule` (Halmos), `test/integrations/DavySafeGuard.t.sol` against real Safe v1.4.1 bytecode |
| Deployment lands at the predicted addresses on forks of all three testnets | `test/deploy/DeployDryRun.t.sol` |

Not covered by formal methods: the curve arithmetic and the drand verification are tested against vectors and
fuzzed, not proven. Halmos covers the level rule, the mirrors, the guards and the relay payload; it cannot build
the lamp itself (its constructor verifies a BLS signature through precompiles Halmos does not model), which is
why the level rule lives in a pure library.

## Where we most want eyes

1. Curve arithmetic at the edges: points at infinity inside the double-and-add, `h == 0` in mixed addition,
   the final projective comparison, and whether any `k` other than the discrete log can pass.
2. Whether anyone, the deployer included, could know or steer a target key: the beacon check, the domain
   separation, the try-and-increment proof of non-residues.
3. Commit-reveal: front-running, griefing a solver's commitment, replay across rungs, chains or deployments.
4. Cross-chain: alias checks and the OP Stack sender check, ordering, what a delayed, failed or replayed
   message can and cannot do to a mirror.
5. The Safe guard: any owner-signed path around the Delay at high threat.

## Known issues and design decisions

These are deliberate. Reports that only restate them will be closed as known.

1. **Bounties are not refundable.** ETH on a rung that never trips stays in the lamp forever. There is no
   owner who could return it.
2. **The round's announcement is procedural.** The constructor proves the signature is quicknet's for the
   given round; it cannot prove the round was announced in advance. A deployer could pick among past rounds.
   Picking a round selects among hashed points and gives no way to learn a discrete log; the announcement
   (at least 7 days ahead) closes the rest.
3. **The lamp does not say why a key fell.** A classical break trips it too. The whitepaper fixes how to read
   the timing between rungs; the contracts do not compute it.
4. **A quiet lamp is not proof of safety.** Someone with the capability may steal instead of claiming.
5. **Payout forwards all gas to the solver.** A solver contract that reverts, burns gas or returns a large
   payload only affects its own reveal; a failed transfer is recorded in `owed` and can be withdrawn later.
6. **A third party can copy a commitment hash into its own `commit` call.** The hash binds the solver's
   address, so the copy only re-registers the same commitment; it cannot be revealed by anyone else.
7. **Mirrors depend on relaying and on the rollup.** Nobody is obliged to relay. Integrators set a maximum
   age; a stale mirror makes the guard fail closed. A ticket that is not auto-redeemed can be redeemed by
   anyone for 7 days, then expires; the next relay carries the current state anyway. `receivedAt` is
   informational and is updated by any accepted delivery, including a late one; `isFresh` uses `observedAt`.
8. **Relay refunds go to the caller.** For a contract caller on Ethereum, the Arbitrum Inbox aliases the
   refund address on L2.
9. **`block.timestamp` is used for `lastChange` and freshness**, measured in hours or days.
10. **The lamp needs Prague precompiles.** It is deployed only on Ethereum; on a chain without EIP-2537 the
    constructor reverts.
11. **Deployment can fail with negligible probability** if a point needs more than 64 candidates (odds
    about 2^-64); the deployer would announce another round.
12. **The Safe guard blocks owner-signed transactions entirely** if its signal reverts, the Delay is not
    enabled, or the cooldown is below the minimum. Modules keep working. A Safe with no module that can act
    is locked until the condition clears; this is documented for integrators.
13. **Armed curves are not order-checked on-chain.** The SEC 2 orders are public; checking them would add
    about 2.4 million gas to the deployment and put the Sepolia deployment over the EIP-7825 cap. The deploy
    config takes them from fixed constants and the Rust verifier checks them. A wrong armed order could only
    shrink the set of accepted keys (`test_armedRungsSkipTheOrderCheck`).
14. **Static-analysis suppressions** are inline and each carries its reason (`grep -rn "slither-disable\|wake-disable\|forge-lint: disable" src`).

## Freeze checklist

- [ ] Freeze commit tagged (`audit-v1`) and its hash written at the top of this file
- [ ] Scope table recounted at that commit
- [ ] `forge build` reproduces the testnet bytecode for unchanged contracts (`bun script/verify.ts --check`
      passes)
- [ ] CI green at the tag: tests, `FOUNDRY_PROFILE=ci`, Halmos, Slither, verifier, TypeScript derivation
- [ ] No open TODO in `src/`
- [ ] Mainnet parameters fixed: curves, levels, drand round announcement date, salts
- [ ] Any change after the freeze goes back to the auditor before deployment; mainnet deploys the audited
      commit byte for byte
