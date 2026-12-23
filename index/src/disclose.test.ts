import { describe, expect, test } from 'bun:test'
import type { Address } from 'viem'
import { assessRole } from './assess'
import { countKeys, fixes, holderLine, PROTOCOLS, renderPacket } from './disclose'
import type { Node } from './resolve'
import type { RoleResult, TargetResult } from './scan'
import { TARGETS } from './targets'

const A = '0x1111111111111111111111111111111111111111' as Address
const B = '0x2222222222222222222222222222222222222222' as Address
const C = '0x3333333333333333333333333333333333333333' as Address

const key = (address: Address, exposed: boolean): Node => ({
  address,
  chain: 'ethereum',
  kind: 'eoa',
  exposure: {
    status: exposed ? 'exposed' : 'no-onchain-signature',
    nonces: { ethereum: exposed ? 3 : 0 },
    unreadable: [],
  },
  children: [],
})
const safe = (threshold: number, children: Node[]): Node => ({
  address: B,
  chain: 'ethereum',
  kind: 'safe',
  threshold,
  children,
})
const role = (holder: Node, power: RoleResult['power'] = 'upgrade'): RoleResult => ({
  role: 'owner',
  power,
  holder,
  assessment: assessRole(holder),
})

describe('disclosure packets', () => {
  test('every target belongs to exactly one protocol', () => {
    const grouped = PROTOCOLS.flatMap((p) => p.targets)
    expect(new Set(grouped).size).toBe(grouped.length)
    expect([...grouped].sort()).toEqual(TARGETS.map((t) => t.id).sort())
  })

  test('counts each key once, even when it appears on two paths', () => {
    const k = key(A, true)
    expect(countKeys(safe(2, [k, key(C, false), k]))).toEqual({ keys: 2, exposed: 1 })
  })

  test('a single exposed key is told to move behind a multisig or timelock, and to add a delay', () => {
    const f = fixes(role(key(A, true)))
    expect(f[0]).toContain('single key to a multisig')
    expect(f.some((x) => x.includes('48 hours'))).toBe(true)
  })

  test('one exposed key behind an owned contract gets the single-key advice', () => {
    const owned: Node = { address: B, chain: 'ethereum', kind: 'ownable', children: [key(A, true)] }
    expect(fixes(role(owned, 'mint'))[0]).toContain('single key to a multisig')
  })

  test('a multisig of exposed signers gets the rotation note, not the single-key advice', () => {
    const f = fixes(role(safe(2, [key(A, true), key(C, true)])))
    expect(f[0]).toContain('rotate to fresh keys')
    expect(f.some((x) => x.includes('single key'))).toBe(false)
  })

  test('an admin that cannot move user funds is not called a power that takes everything', () => {
    const r: TargetResult = {
      id: 'm',
      name: 'Core',
      category: 'lending',
      chain: 'ethereum',
      address: A,
      scannedAt: '2026-12-23T00:00:00.000Z',
      blockNumber: '1',
      roles: [role(key(A, true), 'admin')],
      summary: { critical: null, all: null },
      valueAtRisk: { usd: null, basis: 'none', source: 'immutable core', asOf: '2026-12-23' },
    }
    const md = renderPacket('Core Co', [r])
    expect(md).toContain('No role we found can move user funds')
    expect(md).toContain('cannot move user funds')
    expect(md).not.toContain('can take everything)')
  })

  test('a pause role is never told to add a delay', () => {
    const f = fixes(role(key(A, true), 'pause'))
    expect(f.some((x) => x.includes('48 hours'))).toBe(false)
  })

  test('a role behind a long contestable delay with fresh keys needs nothing', () => {
    const t: Node = { address: B, chain: 'ethereum', kind: 'timelock', minDelaySeconds: 7 * 86400, children: [key(A, false)] }
    expect(fixes(role(t))).toEqual([])
  })

  test('the holder line names the kind, threshold and address', () => {
    expect(holderLine(safe(3, [key(A, true), key(C, true), key(A, false)]))).toBe(
      `a Safe multisig, 3 of 3 (\`${B}\` on ethereum)`,
    )
  })

  test('a packet summarizes critical roles and states plainly that it is not a vulnerability report', () => {
    const r: TargetResult = {
      id: 'x',
      name: 'Token',
      category: 'stablecoin',
      chain: 'ethereum',
      address: A,
      scannedAt: '2026-12-23T00:00:00.000Z',
      blockNumber: '1',
      roles: [role(key(A, true)), role(key(B, false), 'pause')],
      summary: { critical: null, all: null },
      valueAtRisk: { usd: 2e9, basis: 'supply', source: 'totalSupply()', asOf: '2026-12-23' },
    }
    const md = renderPacket('Token Co', [r])
    expect(md).toContain('1 role that can take everything')
    expect(md).toContain('in 1, keys whose public key is already on-chain can act')
    expect(md).toContain('Neither is a vulnerability today')
    expect(md).toContain('Value at risk: $2.00B')
  })
})
