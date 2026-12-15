import { getAddress, parseAbi, type Address, type Hex } from 'viem'
import { client, type ChainKey } from './chains'
import { accountTypeFromCode, exposureOf, ZERO, type AccountType, type Exposure } from './classify'
import { roleHints } from './hints'
import { labelOf, roleMembers, type MemberSource } from './roles'

export const SLOTS = {
  /** EIP-1967 admin slot: bytes32(uint256(keccak256('eip1967.proxy.admin')) - 1) */
  eip1967Admin: '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103',
  /** ZeppelinOS legacy admin slot: keccak256('org.zeppelinos.proxy.admin') */
  zosAdmin: '0x10d6a54a4754c8869d6886b5f5d7fbfa5b4522237ea5c60d11bc4e7a1ff9390b',
} as const satisfies Record<string, Hex>

/** Arbitrum and OP Stack both offset L1 contract senders by this amount on L2. */
export const ALIAS_OFFSET = 0x1111000000000000000000000000000000001111n

export function unalias(l2: Address): Address {
  const n = (BigInt(l2) - ALIAS_OFFSET + (1n << 160n)) % (1n << 160n)
  return getAddress(`0x${n.toString(16).padStart(40, '0')}`)
}

const ABI = parseAbi([
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function required() view returns (uint256)',
  'function getMinDelay() view returns (uint256)',
  'function owner() view returns (address)',
  'function admin() view returns (address)',
  'function delay() view returns (uint256)',
  'function authority() view returns (address)',
  'function hat() view returns (address)',
  'function proposalThreshold() view returns (uint256)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
])

export type ControllerKind =
  | AccountType
  | 'safe'
  | 'multisig-legacy'
  | 'timelock'
  | 'timelock-compound'
  | 'governor'
  | 'ds-auth'
  | 'access-control'
  | 'ownable'
  | 'l1-alias'
  | 'set'
  | 'unknown-contract'

export interface Node {
  address: Address
  chain: ChainKey
  kind: ControllerKind
  /** How this node controls its parent, for example a role name. */
  via?: string
  exposure?: Exposure
  threshold?: number
  minDelaySeconds?: number
  /** Where role members came from, for AccessControl contracts. */
  memberSource?: MemberSource
  /** Signers, owner or other controllers, resolved recursively. */
  children: Node[]
  note?: string
}

async function tryRead<T>(
  chain: ChainKey,
  address: Address,
  functionName: string,
  args: readonly unknown[] = [],
): Promise<T | undefined> {
  try {
    return (await client(chain).readContract({ address, abi: ABI, functionName, args } as never)) as T
  } catch {
    return undefined
  }
}

export async function readAddressSlot(chain: ChainKey, address: Address, slot: Hex): Promise<Address> {
  const raw = await client(chain).getStorageAt({ address, slot })
  return getAddress(`0x${(raw ?? '0x').replace(/^0x/, '').padStart(64, '0').slice(24)}`)
}

const MAX_DEPTH = 8

/** Resolve who controls `address`, recursing through multisigs, timelocks, role holders and L1 aliases. */
export async function resolve(chain: ChainKey, address: Address, depth = 0, seen = new Set<string>()): Promise<Node> {
  address = getAddress(address)
  const base = { address, chain }
  const key = `${chain}:${address.toLowerCase()}`
  if (seen.has(key)) return { ...base, kind: 'unknown-contract', children: [], note: 'cycle' }
  if (depth > MAX_DEPTH) return { ...base, kind: 'unknown-contract', children: [], note: 'depth limit' }
  seen.add(key)
  // `seen` holds this node's ancestors only, so a signer shared by two branches is not mistaken for a cycle.
  const next = (c: ChainKey, a: Address) => resolve(c, a, depth + 1, new Set(seen))

  const code = await client(chain).getCode({ address })
  const type = accountTypeFromCode(address, code)
  if (type === 'renounced') return { ...base, kind: 'renounced', children: [] }

  if (type === 'eoa' || type === 'eoa-7702') {
    // On an L2, a codeless address whose unaliased form has code on Ethereum is an L1 contract acting
    // through the bridge. Its L2 nonce can be above zero (each L1-to-L2 message runs as the alias), so the
    // nonce says nothing here; an EOA colliding with contract+offset would need a 2^160 search.
    if (chain !== 'ethereum' && type === 'eoa') {
      const l1 = unalias(address)
      const l1Code = await client('ethereum').getCode({ address: l1 })
      if (l1Code && l1Code !== '0x') {
        return { ...base, kind: 'l1-alias', children: [await next('ethereum', l1)], note: `alias of ${l1} on Ethereum` }
      }
    }
    return { ...base, kind: type, exposure: await exposureOf(address), children: [] }
  }

  // Safe (getThreshold) or Gnosis MultiSigWallet (required).
  const owners = await tryRead<readonly Address[]>(chain, address, 'getOwners')
  if (owners) {
    const threshold = await tryRead<bigint>(chain, address, 'getThreshold')
    const required = threshold === undefined ? await tryRead<bigint>(chain, address, 'required') : undefined
    const children = await Promise.all(owners.map((o) => next(chain, o)))
    if (threshold !== undefined) return { ...base, kind: 'safe', threshold: Number(threshold), children }
    if (required !== undefined) return { ...base, kind: 'multisig-legacy', threshold: Number(required), children }
    return { ...base, kind: 'unknown-contract', children, note: 'has getOwners but no threshold getter' }
  }

  // OpenZeppelin TimelockController: an AccessControl contract with a delay.
  const minDelay = await tryRead<bigint>(chain, address, 'getMinDelay')
  if (minDelay !== undefined) {
    const { children, memberSource, note } = await accessControlChildren(chain, address, next)
    return { ...base, kind: 'timelock', minDelaySeconds: Number(minDelay), memberSource, children, note }
  }

  // Token voting: Compound GovernorBravo style, or Maker's DSChief.
  const proposalThreshold = await tryRead<bigint>(chain, address, 'proposalThreshold')
  if (proposalThreshold !== undefined) {
    return { ...base, kind: 'governor', children: [], note: 'token voting (proposalThreshold)' }
  }
  if ((await tryRead<Address>(chain, address, 'hat')) !== undefined) {
    return { ...base, kind: 'governor', children: [], note: 'DSChief approval voting' }
  }

  // Compound-style Timelock: admin() queues after delay().
  const delay = await tryRead<bigint>(chain, address, 'delay')
  const admin = await tryRead<Address>(chain, address, 'admin')
  if (delay !== undefined && admin !== undefined) {
    return {
      ...base,
      kind: 'timelock-compound',
      minDelaySeconds: Number(delay),
      children: [{ ...(await next(chain, admin)), via: 'admin' }],
    }
  }

  const owner = await tryRead<Address>(chain, address, 'owner')

  // ds-auth (Maker/Sky): owner plus an authority contract that can authorise any caller.
  const authority = await tryRead<Address>(chain, address, 'authority')
  if (authority !== undefined && authority !== ZERO) {
    const children = [{ ...(await next(chain, authority)), via: 'authority' }]
    if (owner && owner !== ZERO) children.push({ ...(await next(chain, owner)), via: 'owner' })
    return {
      ...base,
      kind: 'ds-auth',
      minDelaySeconds: delay === undefined ? undefined : Number(delay),
      children,
    }
  }

  // Generic AccessControl, for example Arbitrum's UpgradeExecutor.
  if ((await tryRead<boolean>(chain, address, 'hasRole', [`0x${'0'.repeat(64)}`, ZERO])) !== undefined) {
    const { children, memberSource, note } = await accessControlChildren(chain, address, next)
    return { ...base, kind: 'access-control', memberSource, children, note }
  }

  if (owner) return { ...base, kind: 'ownable', children: [{ ...(await next(chain, owner)), via: 'owner' }] }

  // Proxy admin slots as a last resort.
  for (const slot of [SLOTS.eip1967Admin, SLOTS.zosAdmin]) {
    const proxyAdmin = await readAddressSlot(chain, address, slot)
    if (proxyAdmin !== ZERO) {
      return {
        ...base,
        kind: 'unknown-contract',
        children: [{ ...(await next(chain, proxyAdmin)), via: 'proxy admin' }],
        note: 'proxy admin slot',
      }
    }
  }

  return { ...base, kind: 'unknown-contract', children: [], note: 'controller not resolved' }
}

async function accessControlChildren(
  chain: ChainKey,
  address: Address,
  next: (c: ChainKey, a: Address) => Promise<Node>,
): Promise<{ children: Node[]; memberSource: MemberSource; note?: string }> {
  const { members, source } = await roleMembers(chain, address, roleHints(chain, address))
  const children: Node[] = []
  for (const m of members) {
    const via = labelOf(m.role)
    if (m.account === ZERO) {
      children.push({ address: ZERO, chain, kind: 'renounced', via, children: [], note: 'open role: anyone' })
      continue
    }
    if (m.account === address) continue // self-administered role
    children.push({ ...(await next(chain, m.account)), via })
  }
  const note =
    source === 'none'
      ? 'role members not enumerated: needs an RPC that serves historical logs'
      : source === 'hints'
        ? 'role members from documented hints only, not exhaustive'
        : undefined
  return { children, memberSource: source, note }
}
