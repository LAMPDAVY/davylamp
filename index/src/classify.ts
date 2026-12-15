import type { Address, Hex } from 'viem'
import { CHAIN_KEYS, client, type ChainKey } from './chains'

export const ZERO = '0x0000000000000000000000000000000000000000'

export type AccountType = 'renounced' | 'eoa' | 'eoa-7702' | 'contract'

/** Classify by code alone. EIP-7702 delegated accounts carry 0xef0100 + 20-byte delegate (23 bytes). */
export function accountTypeFromCode(address: Address, code: Hex | undefined): AccountType {
  if (address.toLowerCase() === ZERO) return 'renounced'
  if (!code || code === '0x') return 'eoa'
  if (code.toLowerCase().startsWith('0xef0100') && code.length === 2 + 23 * 2) return 'eoa-7702'
  return 'contract'
}

export type ExposureStatus = 'exposed' | 'no-onchain-signature' | 'not-applicable'

export interface Exposure {
  status: ExposureStatus
  /** Nonce per chain checked. A nonce above zero means the key has signed there, revealing the public key. */
  nonces: Partial<Record<ChainKey, number>>
  /** Chains whose nonce could not be read. */
  unreadable: ChainKey[]
}

/**
 * Exposure of a key-controlled account across every configured chain (requirement R6).
 * "no-onchain-signature" is not proof of safety: off-chain signatures (permits, Safe confirmations) can
 * reveal the key too (requirement R7).
 */
export async function exposureOf(address: Address, chains: ChainKey[] = CHAIN_KEYS): Promise<Exposure> {
  const results = await Promise.all(
    chains.map(async (key) => {
      try {
        return [key, await client(key).getTransactionCount({ address })] as const
      } catch {
        return [key, undefined] as const
      }
    }),
  )
  const nonces: Partial<Record<ChainKey, number>> = {}
  const unreadable: ChainKey[] = []
  for (const [key, n] of results) {
    if (n === undefined) unreadable.push(key)
    else nonces[key] = n
  }
  const exposed = Object.values(nonces).some((n) => n > 0)
  return { status: exposed ? 'exposed' : 'no-onchain-signature', nonces, unreadable }
}
