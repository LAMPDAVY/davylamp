# Davy Lamp contracts

Foundry project for the Davy Lamp canary, curve verifiers and L2 mirrors.

Status: curve verifiers and benchmarks; the Davy Lamp contract itself is not written yet.

## Layout (planned)

| Path | Contents |
|---|---|
| `src/DavyLamp.sol` | Rungs, commit-reveal claims, `threatLevel` and `warningLevel`, bounties, relays |
| `src/verifiers/` | One verifier per curve (secp256k1 through the `ecrecover` trick, others in Solidity) |
| `src/mirrors/` | `DavyLampMirror` for Arbitrum-family chains and for OP Stack chains |
| `src/guard/` | Integrator guard library |
| `test/` | Unit, fuzz, invariant and mainnet-fork tests |
| `script/` | Deployment scripts (CREATE2 / CreateX) |

## Commands

```sh
forge build
forge test
FOUNDRY_PROFILE=ci forge test   # heavier fuzz and invariant runs
```

RPC URLs come from environment variables named in `foundry.toml` (see `../.env.example`).
