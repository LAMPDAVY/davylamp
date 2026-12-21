import type { Address, Hex } from 'viem'
import type { ChainKey } from './chains'
import { SLOTS } from './resolve'
import type { ValueBasis } from './value'

export type Power = 'upgrade' | 'mint' | 'admin' | 'freeze' | 'pause' | 'rescue' | 'chain'

export type RoleSource =
  /** A getter returning one address. */
  | { type: 'call'; fn: string }
  /** A getter returning address[], for example ArbOwnerPublic.getAllChainOwners(). */
  | { type: 'list'; fn: string }
  /** An address in a storage slot, for example a proxy admin. */
  | { type: 'slot'; slot: Hex }
  /** A ds-auth ward: the holder is documented, and wards(holder) must read 1. */
  | { type: 'ward'; holder: Address }

export interface Role {
  name: string
  power: Power
  source: RoleSource
}

export type Category = 'stablecoin' | 'wrapped-btc' | 'lending' | 'dex' | 'restaking' | 'chain'

export interface Target {
  id: string
  name: string
  category: Category
  chain: ChainKey
  address: Address
  roles: Role[]
  /** How the value at risk is measured: what the most powerful role could take or create. */
  value: ValueBasis
}

const role = (name: string, power: Power, source: RoleSource): Role => ({ name, power, source })
const call = (fn: string): RoleSource => ({ type: 'call', fn })
const zosAdmin: RoleSource = { type: 'slot', slot: SLOTS.zosAdmin }
const eip1967Admin: RoleSource = { type: 'slot', slot: SLOTS.eip1967Admin }

/** Circle FiatToken v2 roles, shared by USDC everywhere and by cbBTC. */
const fiatTokenRoles: Role[] = [
  role('proxyAdmin', 'upgrade', zosAdmin),
  role('owner', 'admin', call('owner')),
  role('masterMinter', 'mint', call('masterMinter')),
  role('pauser', 'pause', call('pauser')),
  role('blacklister', 'freeze', call('blacklister')),
  role('rescuer', 'rescue', call('rescuer')),
]

const ARB_OWNER_PUBLIC: Address = '0x000000000000000000000000000000000000006b'

/**
 * Davy Index universe v0: 20 targets. Inclusion criteria are in the docs; addresses were checked on-chain
 * when added (code present, role getters answer).
 */
export const TARGETS: Target[] = [
  // Stablecoins
  {
    id: 'usdc-ethereum',
    name: 'USDC',
    category: 'stablecoin',
    chain: 'ethereum',
    address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    roles: fiatTokenRoles,
    value: { kind: 'supply', price: 'face' },
  },
  {
    id: 'usdc-arbitrum',
    name: 'USDC',
    category: 'stablecoin',
    chain: 'arbitrum',
    address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    roles: fiatTokenRoles,
    value: { kind: 'supply', price: 'face' },
  },
  {
    id: 'usdc-base',
    name: 'USDC',
    category: 'stablecoin',
    chain: 'base',
    address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    roles: fiatTokenRoles,
    value: { kind: 'supply', price: 'face' },
  },
  {
    id: 'usdt-ethereum',
    name: 'USDT',
    category: 'stablecoin',
    chain: 'ethereum',
    address: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    roles: [role('owner', 'admin', call('owner'))],
    value: { kind: 'supply', price: 'face' },
  },
  {
    id: 'usdt0-arbitrum',
    name: 'USDT0',
    category: 'stablecoin',
    chain: 'arbitrum',
    address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9',
    roles: [role('proxyAdmin', 'upgrade', eip1967Admin), role('owner', 'admin', call('owner'))],
    value: { kind: 'supply', price: 'face' },
  },
  {
    id: 'usds-ethereum',
    name: 'USDS',
    category: 'stablecoin',
    chain: 'ethereum',
    address: '0xdC035D45d973E3EC169d2276DDab16f1e407384F',
    // MCD_PAUSE_PROXY, the governance executor of Sky (formerly Maker).
    roles: [role('ward', 'admin', { type: 'ward', holder: '0xBE8E3e3618f7474F8cB1d074A26afFef007E98FB' })],
    value: { kind: 'supply', price: 'face' },
  },
  {
    id: 'usde-ethereum',
    name: 'USDe',
    category: 'stablecoin',
    chain: 'ethereum',
    address: '0x4c9EDD5852cd905f086C759E8383e09bff1E68B3',
    roles: [role('owner', 'admin', call('owner')), role('minter', 'mint', call('minter'))],
    value: { kind: 'supply', price: 'face' },
  },
  {
    id: 'pyusd-ethereum',
    name: 'PYUSD',
    category: 'stablecoin',
    chain: 'ethereum',
    address: '0x6c3ea9036406852006290770BEdFcAbA0e23A0e8',
    roles: [role('proxyAdmin', 'upgrade', zosAdmin), role('owner', 'admin', call('owner'))],
    value: { kind: 'supply', price: 'face' },
  },

  // Wrapped BTC
  {
    id: 'wbtc-ethereum',
    name: 'WBTC',
    category: 'wrapped-btc',
    chain: 'ethereum',
    address: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599',
    roles: [role('owner', 'mint', call('owner'))],
    value: { kind: 'supply', price: 'btc' },
  },
  {
    id: 'cbbtc-ethereum',
    name: 'cbBTC',
    category: 'wrapped-btc',
    chain: 'ethereum',
    address: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf',
    roles: fiatTokenRoles,
    value: { kind: 'supply', price: 'btc' },
  },
  {
    id: 'cbbtc-base',
    name: 'cbBTC',
    category: 'wrapped-btc',
    chain: 'base',
    address: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf',
    roles: fiatTokenRoles,
    value: { kind: 'supply', price: 'btc' },
  },

  // Lending
  {
    id: 'aave-v3-ethereum',
    name: 'Aave v3 (PoolAddressesProvider)',
    category: 'lending',
    chain: 'ethereum',
    address: '0x2f39d218133AFaB8F2B819B1066c7E434Ad94E9e',
    roles: [role('owner', 'upgrade', call('owner')), role('aclAdmin', 'admin', call('getACLAdmin'))],
    value: {
      kind: 'defillama',
      slug: 'aave-v3',
      chain: 'Ethereum',
      note: 'upper bound: every Aave v3 market on Ethereum, of which this provider is one; deposits minus borrows',
    },
  },
  {
    id: 'compound-v3-usdc-ethereum',
    name: 'Compound v3 cUSDCv3',
    category: 'lending',
    chain: 'ethereum',
    address: '0xc3d688B66703497DAA19211EEdff47f25384cdc3',
    roles: [
      role('proxyAdmin', 'upgrade', eip1967Admin),
      role('governor', 'admin', call('governor')),
      role('pauseGuardian', 'pause', call('pauseGuardian')),
    ],
    value: { kind: 'comet-base' },
  },
  {
    id: 'morpho-blue-ethereum',
    name: 'Morpho Blue',
    category: 'lending',
    chain: 'ethereum',
    address: '0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb',
    // Immutable core: the owner only enables models and sets fees.
    roles: [role('owner', 'admin', call('owner'))],
    value: { kind: 'none', reason: 'immutable core: the owner can enable models and set a fee, not move deposits' },
  },

  // DEX
  {
    id: 'uniswap-v3-ethereum',
    name: 'Uniswap v3 Factory',
    category: 'dex',
    chain: 'ethereum',
    address: '0x1F98431c8aD98523631AE4a59f267346ea31F984',
    roles: [role('owner', 'admin', call('owner'))],
    value: { kind: 'none', reason: 'the factory owner can turn on protocol fees and add fee tiers, not move liquidity' },
  },

  // Restaking
  {
    id: 'eigenlayer-ethereum',
    name: 'EigenLayer StrategyManager',
    category: 'restaking',
    chain: 'ethereum',
    address: '0x858646372CC42E1A627fcE94aa7A7033e7CF075A',
    roles: [role('proxyAdmin', 'upgrade', eip1967Admin), role('owner', 'admin', call('owner'))],
    value: {
      kind: 'defillama',
      slug: 'eigenlayer',
      chain: 'Ethereum',
      note: 'restaked assets EigenLayer holds on Ethereum, as DefiLlama counts them',
    },
  },

  // Chains: who can upgrade the rollup on L1 and who owns the chain on L2.
  {
    id: 'arbitrum-one-l1',
    name: 'Arbitrum One rollup',
    category: 'chain',
    chain: 'ethereum',
    address: '0x4DCeB440657f21083db8aDd07665f8ddBe1DCfc0',
    roles: [role('proxyAdmin', 'upgrade', eip1967Admin)],
    value: { kind: 'ethbeat', project: 'arbitrum' },
  },
  {
    id: 'arbitrum-one-l2',
    name: 'Arbitrum One chain owners',
    category: 'chain',
    chain: 'arbitrum',
    address: ARB_OWNER_PUBLIC,
    roles: [role('chainOwners', 'chain', { type: 'list', fn: 'getAllChainOwners' })],
    value: { kind: 'ethbeat', project: 'arbitrum' },
  },
  {
    id: 'base-l1',
    name: 'Base OptimismPortal',
    category: 'chain',
    chain: 'ethereum',
    address: '0x49048044D57e1C92A77f79988d21Fa8fAF74E97e',
    roles: [role('proxyAdmin', 'upgrade', eip1967Admin)],
    value: { kind: 'ethbeat', project: 'base' },
  },
  {
    id: 'robinhood-chain-l2',
    name: 'Robinhood Chain chain owners',
    category: 'chain',
    chain: 'robinhood',
    address: ARB_OWNER_PUBLIC,
    roles: [role('chainOwners', 'chain', { type: 'list', fn: 'getAllChainOwners' })],
    value: { kind: 'ethbeat', project: 'robinhood' },
  },
]
