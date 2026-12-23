import { describe, expect, test } from 'bun:test'
import type { DependenceGrade, ExposureGrade } from './assess'
import type { RoleResult, TargetResult } from './scan'
import { scoreTarget } from './score'
import type { Power } from './targets'

const role = (name: string, power: Power, exposure: ExposureGrade, dependence: DependenceGrade, certain = true) =>
  ({
    role: name,
    power,
    assessment: { exposure, exposureCertain: certain, dependence, dependenceCertain: true, delaySeconds: null },
  }) as unknown as RoleResult

const target = (roles: RoleResult[], basis: 'supply' | 'none' = 'supply') =>
  ({ roles, valueAtRisk: { usd: basis === 'none' ? null : 1, basis, source: '', asOf: '' } }) as Pick<
    TargetResult,
    'roles' | 'valueAtRisk'
  >

describe('score v0.1, the worked examples in index/METHOD.md', () => {
  test('a token upgraded and minted by one exposed key, paused by a fresh key: 8, E', () => {
    const s = scoreTarget(
      target([
        role('proxyAdmin', 'upgrade', 'exposed', 'instant'),
        role('minter', 'mint', 'exposed', 'instant'),
        role('pauser', 'pause', 'not-exposed', 'instant'),
      ]),
    )
    expect(s).toMatchObject({ score: 8, letter: 'E', weakestCritical: { role: 'proxyAdmin', points: 0 } })
  })

  test('a market upgraded by an exposed multisig behind three days, paused by an instant multisig: 30, D', () => {
    const s = scoreTarget(
      target([
        role('proxyAdmin', 'upgrade', 'exposed', 'delayed'),
        role('pauseGuardian', 'pause', 'exposed', 'instant'),
      ]),
    )
    expect(s).toMatchObject({ score: 30, letter: 'D' })
  })

  test('a rollup upgraded only through token governance with nothing exposed: 100, A', () => {
    expect(scoreTarget(target([role('upgrader', 'upgrade', 'not-exposed', 'no-signer-path')]))).toMatchObject({
      score: 100,
      letter: 'A',
      weakestLimited: null,
    })
  })

  test('an owner that cannot move user funds is scored as a limited role', () => {
    const s = scoreTarget(target([role('owner', 'admin', 'exposed', 'instant')], 'none'))
    expect(s.weakestCritical).toBeNull()
    expect(s).toMatchObject({ score: 85, letter: 'B' })
  })

  test('a possibly exposed key counts as worse than a fresh one, and marks the score uncertain', () => {
    const fresh = scoreTarget(target([role('owner', 'upgrade', 'not-exposed', 'delayed')]))
    const unsure = scoreTarget(target([role('owner', 'upgrade', 'possibly-exposed', 'delayed', false)]))
    expect(fresh.score).toBe(Math.round(0.85 * 85 + 0.15 * 100))
    expect(unsure.score).toBeLessThan(fresh.score)
    expect(unsure.uncertain).toBe(true)
    expect(fresh.uncertain).toBe(false)
  })

  test('the weakest critical role decides, however many strong ones there are', () => {
    const strong = Array.from({ length: 5 }, (_, i) => role(`r${i}`, 'admin', 'not-exposed', 'no-signer-path'))
    const s = scoreTarget(target([...strong, role('minter', 'mint', 'exposed', 'short-delay')]))
    expect(s.weakestCritical).toEqual({ role: 'minter', points: 10 })
  })
})
