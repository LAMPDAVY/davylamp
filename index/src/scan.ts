import { parseAbi, type Address } from 'viem'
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
    let holder: Address
    if (role.source.type === 'slot') {
      holder = await readAddressSlot(t.chain, t.address, role.source.slot)
    } else {
      holder = (await c.readContract({
        address: t.address,
        abi: parseAbi([`function ${role.source.fn}() view returns (address)`]),
        functionName: role.source.fn,
        blockNumber,
      } as never)) as Address
    }
    roles.push({ role: role.name, power: role.power, holder: await resolve(t.chain, holder) })
  }
  return {
    id: t.id,
    name: t.name,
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
    let detail = n.kind
    if (n.threshold !== undefined) detail += ` ${n.threshold} of ${n.children.length}`
    if (n.minDelaySeconds !== undefined) detail += ` delay ${n.minDelaySeconds}s`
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
