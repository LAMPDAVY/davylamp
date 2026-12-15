#!/usr/bin/env bash
# Davy Index: quick exposure check of USDC and USDT admin roles on Ethereum.
# Read-only: calls public view functions and reads code, nonce and storage. Sends no transaction.
# Requires Foundry's `cast`. Override the RPC with RPC=<url>.
set -euo pipefail

RPC="${RPC:-https://ethereum-rpc.publicnode.com}"

describe() {
  local addr="$1" code nonce kind exposed
  if [ "$addr" = "0x0000000000000000000000000000000000000000" ]; then
    printf '    %s  renounced (no key)\n' "$addr"
    return
  fi
  code=$(cast code "$addr" --rpc-url "$RPC")
  nonce=$(cast nonce "$addr" --rpc-url "$RPC")
  if [ "$code" = "0x" ] || [[ "$code" == 0xef0100* && ${#code} -eq 48 ]]; then
    # Plain EOA, or an EIP-7702 delegated EOA (0xef0100 + 20-byte delegate): both are controlled by an ECDSA key.
    if [ "$code" = "0x" ]; then kind="EOA"; else kind="EOA-7702"; fi
    if [ "$nonce" -gt 0 ]; then
      exposed="public key exposed"
    else
      # Nonce 0 here does not rule out signatures on other chains or off-chain (permits, Safe confirmations).
      exposed="no on-chain signature on this chain"
    fi
  else
    kind="contract"
    exposed="recurse into signers"
  fi
  printf '    %s  %-8s nonce=%-6s %s\n' "$addr" "$kind" "$nonce" "$exposed"
}

echo "USDC (Ethereum)"
USDC=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
for role in owner masterMinter pauser blacklister rescuer; do
  echo "  $role:"
  describe "$(cast call "$USDC" "${role}()(address)" --rpc-url "$RPC")"
done
# ZeppelinOS proxy admin slot: keccak256("org.zeppelinos.proxy.admin")
slot=$(cast storage "$USDC" 0x10d6a54a4754c8869d6886b5f5d7fbfa5b4522237ea5c60d11bc4e7a1ff9390b --rpc-url "$RPC")
echo "  proxyAdmin:"
describe "0x${slot:26}"

echo "USDT (Ethereum)"
USDT=0xdAC17F958D2ee523a2206206994597C13D831ec7
owner=$(cast call "$USDT" "owner()(address)" --rpc-url "$RPC")
echo "  owner:"
describe "$owner"
required=$(cast call "$owner" "required()(uint256)" --rpc-url "$RPC" 2>/dev/null || echo "?")
owners=$(cast call "$owner" "getOwners()(address[])" --rpc-url "$RPC")
echo "  multisig: ${required} of signers below"
for signer in $(echo "$owners" | tr -d '[],'); do
  describe "$signer"
done
