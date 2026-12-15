import { getAddress, type Address } from 'viem'
import type { ChainKey } from './chains'

/**
 * Role holders documented by a project, for AccessControl contracts on chains where the scanner cannot
 * read historical logs. Every hint is checked with hasRole before it is used, so a stale hint drops out,
 * but a missing one goes unseen: results built from hints are flagged as not exhaustive.
 */
const HINTS: Record<string, { holders: Address[]; source: string }> = {
  // Arbitrum One L1 UpgradeExecutor: Security Council (emergency) and the L1 timelock (governance path).
  'ethereum:0x3fffbadaf827559da092217e474760e2b2c3cedd': {
    holders: ['0xF06E95eF589D9c38af242a8AAee8375f14023F85', '0xE6841D92B0C345144506576eC13ECf5103aC7f49'],
    source: 'https://docs.arbitrum.foundation/deployment-addresses',
  },
}

export function roleHints(chain: ChainKey, address: Address): Address[] {
  return (HINTS[`${chain}:${address.toLowerCase()}`]?.holders ?? []).map((a) => getAddress(a))
}
