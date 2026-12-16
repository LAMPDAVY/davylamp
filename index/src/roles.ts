import { getAddress, keccak256, parseAbi, parseAbiItem, toBytes, type Address, type Hex } from 'viem'
import { client, etherscanChainId, logRange, type ChainKey } from './chains'
import { etherscanLogs } from './etherscan'

/** Role names whose hash we recognise. Unknown hashes are reported raw. */
const ROLE_NAMES = [
  'ADMIN_ROLE',
  'EXECUTOR_ROLE',
  'PROPOSER_ROLE',
  'CANCELLER_ROLE',
  'TIMELOCK_ADMIN_ROLE',
  'MINTER_ROLE',
  'BURNER_ROLE',
  'PAUSER_ROLE',
  'UNPAUSER_ROLE',
  'UPGRADER_ROLE',
  'OPERATOR_ROLE',
  'GUARDIAN_ROLE',
  'MANAGER_ROLE',
  'POOL_ADMIN',
  'EMERGENCY_ADMIN',
  'RISK_ADMIN',
  'ASSET_LISTING_ADMIN',
  // Ethena (USDe) minting contract.
  'GATEKEEPER_ROLE',
  'REDEEMER_ROLE',
  'COLLATERAL_MANAGER_ROLE',
] as const

export const DEFAULT_ADMIN_ROLE: Hex = `0x${'0'.repeat(64)}`

export const ROLE_LABELS: Record<Hex, string> = {
  [DEFAULT_ADMIN_ROLE]: 'DEFAULT_ADMIN_ROLE',
  ...Object.fromEntries(ROLE_NAMES.map((n) => [keccak256(toBytes(n)), n])),
}

export const roleHash = (name: (typeof ROLE_NAMES)[number]): Hex => keccak256(toBytes(name))

export const labelOf = (role: Hex): string => ROLE_LABELS[role.toLowerCase() as Hex] ?? role

const ABI = parseAbi([
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function getRoleMemberCount(bytes32 role) view returns (uint256)',
  'function getRoleMember(bytes32 role, uint256 index) view returns (address)',
])

const GRANTED = parseAbiItem('event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender)')
const GRANTED_TOPIC = keccak256(toBytes('RoleGranted(bytes32,address,address)'))

export interface RoleMember {
  role: Hex
  account: Address
}

export type MemberSource = 'enumerable' | 'logs' | 'etherscan' | 'hints' | 'none'

export interface Members {
  members: RoleMember[]
  source: MemberSource
}

/** Members of every role on an AccessControl contract, verified with hasRole at the latest block. */
export async function roleMembers(chain: ChainKey, address: Address, hints: Address[] = []): Promise<Members> {
  const c = client(chain)
  const candidates = new Map<string, RoleMember>()
  const add = (role: Hex, account: Address) =>
    candidates.set(`${role.toLowerCase()}:${account.toLowerCase()}`, { role, account: getAddress(account) })

  // 1. AccessControlEnumerable: exact, no history needed, but only for role hashes we know.
  let enumerable = false
  for (const role of Object.keys(ROLE_LABELS) as Hex[]) {
    let count: bigint
    try {
      count = (await c.readContract({ address, abi: ABI, functionName: 'getRoleMemberCount', args: [role] })) as bigint
    } catch {
      break
    }
    enumerable = true
    for (let i = 0n; i < count; i++) {
      add(role, (await c.readContract({ address, abi: ABI, functionName: 'getRoleMember', args: [role, i] })) as Address)
    }
  }

  // 2. RoleGranted history: complete for every role hash. Etherscan where its free plan covers the chain,
  //    otherwise the RPC where it serves historical logs.
  let history: 'etherscan' | 'logs' | undefined
  const esChain = etherscanChainId(chain)
  if (esChain !== undefined) {
    try {
      const logs = await etherscanLogs(esChain, address, GRANTED_TOPIC)
      for (const l of logs) {
        const [, role, account] = l.topics
        if (role && account) add(role, getAddress(`0x${account.slice(26)}`))
      }
      history = 'etherscan'
    } catch {
      // Fall through to the RPC.
    }
  }
  const range = logRange(chain)
  if (history === undefined && range !== undefined) {
    try {
      const head = await c.getBlockNumber()
      for (let from = 0n; from <= head; from += range) {
        const to = from + range - 1n > head ? head : from + range - 1n
        const logs = await c.getLogs({ address, event: GRANTED, fromBlock: from, toBlock: to })
        for (const l of logs) add(l.args.role!, l.args.account!)
      }
      history = 'logs'
    } catch {
      // Fall through to hints.
    }
  }
  const fromLogs = history !== undefined

  // 3. Hints: addresses documented by the project, checked against every known role.
  if (!fromLogs) {
    for (const account of hints) for (const role of Object.keys(ROLE_LABELS) as Hex[]) add(role, account)
  }

  // Revoked roles and wrong hints drop out here: hasRole is the source of truth.
  const verified: RoleMember[] = []
  for (const m of candidates.values()) {
    const has = (await c.readContract({
      address,
      abi: ABI,
      functionName: 'hasRole',
      args: [m.role, m.account],
    })) as boolean
    if (has) verified.push(m)
  }

  const source: MemberSource = history ?? (enumerable ? 'enumerable' : hints.length ? 'hints' : 'none')
  return { members: verified, source }
}
