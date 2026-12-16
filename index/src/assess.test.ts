import { describe, expect, test } from 'bun:test'
import type { Address } from 'viem'
import { assessNode, assessRole, summarize } from './assess'
import type { Node } from './resolve'

const A = '0x1111111111111111111111111111111111111111' as Address
const DAY = 86_400

const eoa = (exposed: boolean, unreadable = false): Node => ({
  address: A,
  chain: 'ethereum',
  kind: 'eoa',
  exposure: {
    status: exposed ? 'exposed' : 'no-onchain-signature',
    nonces: { ethereum: exposed ? 5 : 0 },
    unreadable: unreadable ? ['base'] : [],
  },
  children: [],
})
const node = (kind: Node['kind'], children: Node[] = [], extra: Partial<Node> = {}): Node => ({
  address: A,
  chain: 'ethereum',
  kind,
  children,
  ...extra,
})
const safe = (t: number, ...owners: Node[]) => node('safe', owners, { threshold: t })
const via = (n: Node, v: string): Node => ({ ...n, via: v })

describe('exposure axis', () => {
  test('an exposed EOA is exposed and instant', () => {
    expect(assessRole(eoa(true))).toEqual({
      exposure: 'exposed',
      exposureCertain: true,
      dependence: 'instant',
      dependenceCertain: true,
      delaySeconds: 0,
    })
  })
  test('a fresh EOA is not exposed but still instant: an on-spend attack needs no prior exposure', () => {
    const a = assessRole(eoa(false))
    expect(a.exposure).toBe('not-exposed')
    expect(a.dependence).toBe('instant')
  })
  test('an unreadable chain makes a fresh key only possibly safe', () => {
    const a = assessRole(eoa(false, true))
    expect(a.exposure).toBe('possibly-exposed')
    expect(a.exposureCertain).toBe(false)
  })
  test('a Safe is exposed only when enough owners are', () => {
    expect(assessRole(safe(2, eoa(true), eoa(false), eoa(false))).exposure).toBe('not-exposed')
    expect(assessRole(safe(2, eoa(true), eoa(true), eoa(false))).exposure).toBe('exposed')
  })
  test('a set or an owner chain is as weak as its weakest member', () => {
    expect(assessRole(node('set', [eoa(false), eoa(true)])).exposure).toBe('exposed')
    expect(assessRole(node('ownable', [safe(1, eoa(true))])).exposure).toBe('exposed')
  })
})

describe('signature dependence axis', () => {
  test('a timelock delays its proposers; cancellers and executors cannot start an action', () => {
    const tl = node(
      'timelock',
      [via(safe(3, eoa(true), eoa(true), eoa(true)), 'PROPOSER_ROLE'), via(eoa(true), 'CANCELLER_ROLE'), via(eoa(true), 'EXECUTOR_ROLE')],
      { minDelaySeconds: 3 * DAY, memberSource: 'logs' },
    )
    const a = assessRole(tl)
    expect(a.dependence).toBe('delayed')
    expect(a.delaySeconds).toBe(3 * DAY)
    expect(a.exposure).toBe('exposed') // still exposed: the delay is what makes it contestable
  })
  test('under 48 hours is a short delay', () => {
    const tl = node('timelock', [via(eoa(false), 'PROPOSER_ROLE')], { minDelaySeconds: DAY, memberSource: 'logs' })
    expect(assessRole(tl).dependence).toBe('short-delay')
  })
  test('the fastest path decides: a direct owner bypasses a timelock', () => {
    const tl = node('timelock', [via(eoa(true), 'PROPOSER_ROLE')], { minDelaySeconds: 7 * DAY, memberSource: 'logs' })
    expect(assessRole(node('set', [tl, eoa(false)])).dependence).toBe('instant')
  })
  test('a Safe waits for its t-th fastest owner', () => {
    const slow = node('timelock', [via(eoa(true), 'PROPOSER_ROLE')], { minDelaySeconds: 5 * DAY, memberSource: 'logs' })
    expect(assessNode(safe(2, eoa(true), slow)).delay.worst).toBe(5 * DAY)
    expect(assessNode(safe(1, eoa(true), slow)).delay.worst).toBe(0)
  })
  test('governance and renounced roles have no signer path', () => {
    const gov = node('timelock-compound', [node('governor')], { minDelaySeconds: 2 * DAY })
    expect(assessRole(gov)).toMatchObject({ exposure: 'not-exposed', dependence: 'no-signer-path', delaySeconds: null })
    expect(assessRole(node('renounced')).dependence).toBe('no-signer-path')
  })
  test('nested delays add up', () => {
    const inner = node('timelock-compound', [eoa(true)], { minDelaySeconds: DAY })
    const outer = node('timelock', [via(inner, 'PROPOSER_ROLE')], { minDelaySeconds: DAY, memberSource: 'logs' })
    expect(assessRole(outer)).toMatchObject({ dependence: 'delayed', delaySeconds: 2 * DAY })
  })
})

describe('unknowns', () => {
  test('an unresolved contract is graded worst case and marked uncertain', () => {
    const a = assessRole(node('unknown-contract', [], { note: 'controller not resolved' }))
    expect(a).toMatchObject({ exposure: 'possibly-exposed', exposureCertain: false, dependence: 'instant', dependenceCertain: false })
  })
  test('a cycle adds no path of its own', () => {
    const tl = node('timelock', [via(node('unknown-contract', [], { note: 'cycle' }), 'DEFAULT_ADMIN_ROLE'), via(eoa(false), 'PROPOSER_ROLE')], {
      minDelaySeconds: 3 * DAY,
      memberSource: 'logs',
    })
    expect(assessRole(tl)).toMatchObject({ dependence: 'delayed', dependenceCertain: true, exposure: 'not-exposed' })
  })
  test('role members not enumerated leave room for an unknown instant member', () => {
    const ac = node('access-control', [eoa(false)], { memberSource: 'none' })
    expect(assessRole(ac)).toMatchObject({ exposure: 'possibly-exposed', dependence: 'instant', dependenceCertain: true })
  })
})

describe('summarize', () => {
  test('the weakest critical role decides; pause and freeze roles do not', () => {
    const roles = [
      { power: 'upgrade' as const, assessment: assessRole(node('timelock-compound', [node('governor')], { minDelaySeconds: DAY })) },
      { power: 'pause' as const, assessment: assessRole(eoa(true)) },
      { power: 'mint' as const, assessment: assessRole(safe(2, eoa(true), eoa(false), eoa(false))) },
    ]
    const s = summarize(roles)
    expect(s.critical).toEqual({ exposure: 'not-exposed', dependence: 'instant' })
    expect(s.all).toEqual({ exposure: 'exposed', dependence: 'instant' })
  })
})
