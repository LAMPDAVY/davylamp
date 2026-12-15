import { getAddress, parseAbi, type Address } from 'viem'
import { client } from './chains'
import { readAddressSlot, resolve, type Node } from './resolve'
import type { Power, Target } from './targets'

export interface RoleResult {
  role: string
  power: Power
  holder: Node
}

export interface TargetResult {
  id: string
  name: string
  category: string
  chain: string
  address: Address
  scannedAt: string
  blockNumber: string
  roles: RoleResult[]
}

export async function scanTarget(t: Target): Promise<TargetResult> {
  const c = client(t.chain)
  const blockNumber = await c.getBlockNumber()
  const roles: RoleResult[] = []
  for (const role of t.roles) {
    const src = role.source
    let holder: Node
    if (src.type === 'slot') {
      holder = await resolve(t.chain, await readAddressSlot(t.chain, t.address, src.slot))
    } else if (src.type === 'call') {
      const a = (await c.readContract({
        address: t.address,
        abi: parseAbi([`function ${src.fn}() view returns (address)`]),
        functionName: src.fn,
        blockNumber,
      } as never)) as Address
      holder = await resolve(t.chain, a)
    } else if (src.type === 'list') {
      const list = (await c.readContract({
        address: t.address,
        abi: parseAbi([`function ${src.fn}() view returns (address[])`]),
        functionName: src.fn,
        blockNumber,
      } as never)) as readonly Address[]
      holder = {
        address: t.address,
        chain: t.chain,
        kind: 'set',
        children: await Promise.all(list.map((a) => resolve(t.chain, a))),
        note: `any one of ${list.length}`,
      }
    } else {
      const ward = (await c.readContract({
        address: t.address,
        abi: parseAbi(['function wards(address) view returns (uint256)']),
        functionName: 'wards',
        args: [src.holder],
        blockNumber,
      } as never)) as bigint
      if (ward !== 1n) throw new Error(`${t.id}: documented ward ${src.holder} is not a ward`)
      holder = { ...(await resolve(t.chain, getAddress(src.holder))), note: 'documented ward, verified; other wards not enumerated' }
    }
    roles.push({ role: role.name, power: role.power, holder })
  }
  return {
    id: t.id,
    name: t.name,
    category: t.category,
    chain: t.chain,
    address: t.address,
    scannedAt: new Date().toISOString(),
    blockNumber: blockNumber.toString(),
    roles,
  }
}

/** Human-readable tree, one line per node. */
export function render(r: TargetResult): string {
  const lines = [`${r.name} (${r.chain}) ${r.address}  block ${r.blockNumber}`]
  const walk = (n: Node, indent: string) => {
    let detail = `${n.via ? `${n.via}: ` : ''}${n.kind}`
    if (n.chain !== r.chain) detail += ` @${n.chain}`
    if (n.threshold !== undefined) detail += ` ${n.threshold} of ${n.children.length}`
    if (n.minDelaySeconds !== undefined) detail += ` delay ${n.minDelaySeconds}s`
    if (n.memberSource) detail += ` members:${n.memberSource}`
    if (n.exposure) {
      const nonces = Object.entries(n.exposure.nonces)
        .filter(([, v]) => v > 0)
        .map(([k, v]) => `${k}:${v}`)
        .join(' ')
      detail += `  ${n.exposure.status}${nonces ? ` (${nonces})` : ''}`
      if (n.exposure.unreadable.length) detail += `  unreadable: ${n.exposure.unreadable.join(',')}`
    }
    if (n.note) detail += `  [${n.note}]`
    lines.push(`${indent}${n.address}  ${detail}`)
    for (const child of n.children) walk(child, indent + '    ')
  }
  for (const role of r.roles) {
    lines.push(`  ${role.role} (${role.power}):`)
    walk(role.holder, '    ')
  }
  return lines.join('\n')
}
