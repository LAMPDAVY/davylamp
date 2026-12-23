# Davy Index method, v0.1

How the Davy Index grades a protocol's control over its contracts once elliptic-curve keys become breakable.
Everything here is computed by the open scanner in this folder from public chain data; anyone can rerun it.
Per-protocol results are shared privately with each protocol before anything is published.

## The question

If a quantum computer could derive a private key from a public key, who could take control of this contract,
and how fast? The Index follows each privileged role down to the keys behind it and asks two things about every
path from a key to the role.

## Inputs

**Targets.** One contract on one chain, with its privileged roles: upgrade, mint, admin, chain ownership
(critical: they can take everything) and pause, freeze, rescue (limited). The list and its inclusion criteria
are in `src/targets.ts`.

**Control trees.** Each role's holder is resolved recursively through proxy admin slots, Safe and older
multisigs, OpenZeppelin and Compound timelocks, governors, ds-auth authorities, AccessControl members and
rollup address aliases (`src/resolve.ts`).

**Key exposure.** An account that has sent a transaction has revealed its public key, because the key can be
recovered from any signature. Each key at the end of a path is checked for a nonce above zero on Ethereum,
Arbitrum One, Base and Robinhood Chain (`src/classify.ts`).

## Two grades per role

Each node gives a best and a worst case; anything the scanner cannot read counts as safe in the best case and
unsafe in the worst. Grades come from the worst case (`src/assess.ts`).

| Grade | Values |
|---|---|
| **Exposure**: can keys that have already revealed their public key exercise the role? This is the risk from a slow machine working through published keys | `exposed`, `possibly-exposed` (only the worst case is exposed), `not-exposed` |
| **Signature dependence**: how fast can ECDSA signatures alone exercise it, exposed or not? This is the risk from a machine fast enough to break a key from a signature waiting in the mempool | `instant`, `short-delay` (under 48 hours), `delayed` (48 hours or more that others can see and contest), `no-signer-path` (for example token governance only) |

A multisig counts as exposed when at least its threshold of owners is exposed; a timelock adds its delay to
the fastest proposer.

## Score

Each role earns points from its two grades:

| Exposure | Points | Signature dependence | Points |
|---|---:|---|---:|
| `not-exposed` | 50 | `no-signer-path` | 50 |
| `possibly-exposed` | 20 | `delayed` | 35 |
| `exposed` | 0 | `short-delay` | 10 |
| | | `instant` | 0 |

A target's score is set by its weakest roles, because one path is enough to take control:

```
score = round(0.85 x points of the weakest critical role + 0.15 x points of the weakest limited role)
```

A part with no roles counts as 100. A critical power whose holder cannot move user funds (an immutable lending
core whose owner only enables models, a factory owner who only sets fees) is scored as a limited role; the
value-at-risk step records why (`src/value.ts`).

| Score | Letter |
|---|---|
| 90 to 100 | A |
| 75 to 89 | B |
| 50 to 74 | C |
| 25 to 49 | D |
| 0 to 24 | E |

A `?` after the letter means a deciding grade is a worst case that its best case does not share: something on
the path could not be read, and a correction may raise the score.

**Value at risk** is shown next to the score, never inside it: what the most powerful role could take or create,
with the source of each number. The score measures readiness; the value says what is at stake.

## Worked examples

These protocols are made up. Each matches a test in `src/score.test.ts`.

1. **A token whose upgrade and mint roles sit with one key that has sent transactions, and whose pauser is a
   key that never has.** Weakest critical role: exposed and instant, 0 points. Weakest limited role:
   not exposed but instant, 50. Score 0.85 x 0 + 0.15 x 50 = 8, **E**. Moving the upgrade role to a multisig of
   fresh keys behind a three-day timelock would take it to 0.85 x 85 + 0.15 x 50 = 80, **B**.
2. **A lending market upgraded by a multisig whose signers have all signed before, behind a three-day timelock,
   and paused by an instant multisig of the same kind.** Critical: exposed and delayed, 35. Limited: exposed
   and instant, 0. Score 0.85 x 35 = 30, **D**.
3. **A rollup that can be upgraded only through token governance, with nothing exposed.** Critical: not exposed
   and no signer path, 100. No limited role, so 100. Score **A**.

## What v0.1 does not measure

- **Post-quantum signers.** A path that needs a post-quantum signature would count as `not-exposed` and
  `no-signer-path`; the scanner does not detect such signers yet, so a protocol can report one and it is marked
  as self-reported.
- **Power limits.** A rate-limited minter counts like an unlimited one.
- **Which AccessControl roles can act.** Every member of a role counts.
- **Safe modules.** A Delay module in front of a Safe is not yet read as delay.
- **Governance itself.** Token governance counts as no signer path; the keys of large holders and vote buying
  belong to a later version.
- **Roles not listed for a target.** A score covers the roles in `src/targets.ts`; a role the list misses is not
  in it.

## Reproduce

```sh
git clone https://github.com/LAMPDAVY/davylamp && cd davylamp/index && bun install
bun run scan <target id>     # resolve and grade one target, written to out/<id>.json
bun run scan value <id>      # add its value at risk
bun run scan score           # score every saved target with this method
```

## Versions

The method is versioned and every score carries its version. Points, weights and letter bands change only in a
new version, published here with the reason, and never in the weeks before a protocol's results are published.
