import { getAddress, parseAbi, type Address, type Hex } from 'viem'
import { accountTypeFromCode, exposureOf, ZERO, type AccountType, type Exposure } from './classify'
import { client, type ChainKey } from './chains'

export const SLOTS = {
  /** EIP-1967 admin slot: bytes32(uint256(keccak256('eip1967.proxy.admin')) - 1) */
  eip1967Admin: '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103',
  /** ZeppelinOS legacy admin slot: keccak256('org.zeppelinos.proxy.admin') */
  zosAdmin: '0x10d6a54a4754c8869d6886b5f5d7fbfa5b4522237ea5c60d11bc4e7a1ff9390b',
} as const satisfies Record<string, Hex>

const ABI = parseAbi([
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function required() view returns (uint256)',
  'function getMinDelay() view returns (uint256)',
  'function owner() view returns (address)',
])

export type ControllerKind = AccountType | 'safe' | 'multisig-legacy' | 'timelock' | 'ownable' | 'unknown-contract'

export interface Node {
  address: Address
  kind: ControllerKind
  exposure?: Exposure
  threshold?: number
  minDelaySeconds?: number
  /** Signers, owner or other controllers, resolved recursively. */
  children: Node[]
  note?: string
}

async function tryRead<T>(chain: ChainKey, address: Address, functionName: string): Promise<T | undefined> {
  try {
    return (await client(chain).readContract({ address, abi: ABI, functionName } as never)) as T
  } catch {
    return undefined
  }
}

export async function readAddressSlot(chain: ChainKey, address: Address, slot: Hex): Promise<Address> {
  const raw = await client(chain).getStorageAt({ address, slot })
  return getAddress(`0x${(raw ?? '0x').replace(/^0x/, '').padStart(64, '0').slice(24)}`)
}

/** Resolve who controls `address`, recursing into multisigs, timelock-free owners and Ownable contracts. */
export async function resolve(chain: ChainKey, address: Address, depth = 0, seen = new Set<string>()): Promise<Node> {
  address = getAddress(address)
  const key = address.toLowerCase()
  if (seen.has(key)) return { address, kind: 'unknown-contract', children: [], note: 'cycle' }
  if (depth > 6) return { address, kind: 'unknown-contract', children: [], note: 'depth limit' }
  seen.add(key)

  const code = await client(chain).getCode({ address })
  const type = accountTypeFromCode(address, code)
  if (type === 'renounced') return { address, kind: 'renounced', children: [] }
  if (type === 'eoa' || type === 'eoa-7702') {
    return { address, kind: type, exposure: await exposureOf(address), children: [] }
  }

  // Safe: getOwners + getThreshold.
  const owners = await tryRead<readonly Address[]>(chain, address, 'getOwners')
  if (owners) {
    const threshold = await tryRead<bigint>(chain, address, 'getThreshold')
    const required = threshold === undefined ? await tryRead<bigint>(chain, address, 'required') : undefined
    const children = await Promise.all(owners.map((o) => resolve(chain, o, depth + 1, seen)))
    if (threshold !== undefined) return { address, kind: 'safe', threshold: Number(threshold), children }
    if (required !== undefined) return { address, kind: 'multisig-legacy', threshold: Number(required), children }
    return { address, kind: 'unknown-contract', children, note: 'has getOwners but no threshold getter' }
  }

  // OpenZeppelin TimelockController: proposers live in role events, resolved later.
  const minDelay = await tryRead<bigint>(chain, address, 'getMinDelay')
  if (minDelay !== undefined) {
    return {
      address,
      kind: 'timelock',
      minDelaySeconds: Number(minDelay),
      children: [],
      note: 'proposers and executors not resolved yet (needs role event history)',
    }
  }

  // Ownable.
  const owner = await tryRead<Address>(chain, address, 'owner')
  if (owner) {
    return { address, kind: 'ownable', children: [await resolve(chain, owner, depth + 1, seen)] }
  }

  // Proxy admin slots as a last resort.
  for (const slot of [SLOTS.eip1967Admin, SLOTS.zosAdmin]) {
    const admin = await readAddressSlot(chain, address, slot)
    if (admin !== ZERO) {
      return { address, kind: 'unknown-contract', children: [await resolve(chain, admin, depth + 1, seen)], note: 'proxy admin slot' }
    }
  }

  return { address, kind: 'unknown-contract', children: [], note: 'controller not resolved' }
}
