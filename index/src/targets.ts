import type { Address, Hex } from 'viem'
import type { ChainKey } from './chains'
import { SLOTS } from './resolve'

export type Power = 'upgrade' | 'mint' | 'admin' | 'freeze' | 'pause' | 'rescue'

export type RoleSource = { type: 'call'; fn: string } | { type: 'slot'; slot: Hex }

export interface Role {
  name: string
  power: Power
  source: RoleSource
}

export interface Target {
  id: string
  name: string
  chain: ChainKey
  address: Address
  roles: Role[]
}

/** Initial targets. More protocols and chains are added as the Davy Index universe grows. */
export const TARGETS: Target[] = [
  {
    id: 'usdc-ethereum',
    name: 'USDC',
    chain: 'ethereum',
    address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    roles: [
      { name: 'proxyAdmin', power: 'upgrade', source: { type: 'slot', slot: SLOTS.zosAdmin } },
      { name: 'owner', power: 'admin', source: { type: 'call', fn: 'owner' } },
      { name: 'masterMinter', power: 'mint', source: { type: 'call', fn: 'masterMinter' } },
      { name: 'pauser', power: 'pause', source: { type: 'call', fn: 'pauser' } },
      { name: 'blacklister', power: 'freeze', source: { type: 'call', fn: 'blacklister' } },
      { name: 'rescuer', power: 'rescue', source: { type: 'call', fn: 'rescuer' } },
    ],
  },
  {
    id: 'usdt-ethereum',
    name: 'USDT',
    chain: 'ethereum',
    address: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    roles: [{ name: 'owner', power: 'admin', source: { type: 'call', fn: 'owner' } }],
  },
]
