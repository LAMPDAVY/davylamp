// Davy Index score, method v0.1. Turns the two grades of every role into one number per target, from 0 (any
// exposed key can act at once) to 100 (no key path, nothing exposed), and a letter. The rules are fixed and
// public (index/METHOD.md), so anyone can recompute a score from the scanner's output.
//
// What it does not do: weigh how much value a role controls. That stays next to the score as the value at
// risk, so a large protocol and a small one with the same control structure get the same score.
import { CRITICAL, type DependenceGrade, type ExposureGrade } from './assess'
import type { RoleResult, TargetResult } from './scan'

export const METHOD_VERSION = 'v0.1'

/** At-rest exposure: can keys that have already revealed their public key exercise the role? */
export const EXPOSURE_POINTS: Record<ExposureGrade, number> = {
  'not-exposed': 50,
  // The worst case is exposed but the best case is not: something on the path could not be read.
  'possibly-exposed': 20,
  exposed: 0,
}

/** Signature dependence: how fast can ECDSA signatures alone exercise it? */
export const DEPENDENCE_POINTS: Record<DependenceGrade, number> = {
  'no-signer-path': 50,
  // At least 48 hours that others can see and contest.
  delayed: 35,
  'short-delay': 10,
  instant: 0,
}

/** Share of the score set by the weakest critical role; the rest by the weakest limited role. */
export const CRITICAL_WEIGHT = 0.85

export const LETTERS: { min: number; letter: string }[] = [
  { min: 90, letter: 'A' },
  { min: 75, letter: 'B' },
  { min: 50, letter: 'C' },
  { min: 25, letter: 'D' },
  { min: 0, letter: 'E' },
]

export function rolePoints(role: Pick<RoleResult, 'assessment'>): number {
  return EXPOSURE_POINTS[role.assessment.exposure] + DEPENDENCE_POINTS[role.assessment.dependence]
}

/** A critical power, unless the value-at-risk step found the target's roles cannot move user funds. */
export function isCritical(target: Pick<TargetResult, 'valueAtRisk'>, role: Pick<RoleResult, 'power'>): boolean {
  return CRITICAL.has(role.power) && target.valueAtRisk?.basis !== 'none'
}

export interface Score {
  method: string
  score: number
  letter: string
  /** Weakest critical role and its points; null when no role can take everything. */
  weakestCritical: { role: string; points: number } | null
  weakestLimited: { role: string; points: number } | null
  /** True when a grade on a deciding role is a worst case that its best case does not share. */
  uncertain: boolean
}

function weakest(roles: RoleResult[]): { role: string; points: number; uncertain: boolean } | null {
  let out: { role: string; points: number; uncertain: boolean } | null = null
  for (const r of roles) {
    const points = rolePoints(r)
    if (!out || points < out.points) {
      out = { role: r.role, points, uncertain: !r.assessment.exposureCertain || !r.assessment.dependenceCertain }
    }
  }
  return out
}

export function scoreTarget(t: Pick<TargetResult, 'roles' | 'valueAtRisk'>): Score {
  const critical = weakest(t.roles.filter((r) => isCritical(t, r)))
  const limited = weakest(t.roles.filter((r) => !isCritical(t, r)))
  // A part with no roles costs nothing: a target whose roles cannot move funds is scored on those alone.
  const c = critical?.points ?? 100
  const l = limited?.points ?? 100
  const score = Math.round(CRITICAL_WEIGHT * c + (1 - CRITICAL_WEIGHT) * l)
  return {
    method: METHOD_VERSION,
    score,
    letter: LETTERS.find((x) => score >= x.min)!.letter,
    weakestCritical: critical ? { role: critical.role, points: critical.points } : null,
    weakestLimited: limited ? { role: limited.role, points: limited.points } : null,
    uncertain: Boolean(critical?.uncertain || limited?.uncertain),
  }
}
