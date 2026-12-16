import type { Node } from './resolve'
import type { Power } from './targets'

/**
 * Two-axis assessment of a resolved control tree (methodology "Two axes", decision 0002).
 *
 * Axis 1, at-rest exposure: can the role be exercised with keys whose public keys are already on-chain?
 * That is the risk from a slow machine running a long attack on a published key.
 *
 * Axis 2, signature dependence: how fast can ECDSA signatures alone exercise the role? A machine fast
 * enough to break a key from a signature seen in the mempool (on-spend attack) needs no prior exposure, so
 * what protects a role there is a delay others can contest, or a path that needs no single signer at all.
 *
 * Every node yields a best and a worst case. Unknowns (unresolved contracts, role members that could not be
 * enumerated, chains whose nonce was unreadable) are assumed safe in the best case and unsafe in the worst.
 * Grades come from the worst case and say whether the best case agrees.
 */

export interface Bounds<T> {
  best: T
  worst: T
}

export interface NodeAssessment {
  /** True when the role can be exercised with already-exposed keys alone. */
  exposed: Bounds<boolean>
  /** Seconds of delay on the fastest path that ECDSA signers alone can take; Infinity when there is none. */
  delay: Bounds<number>
}

const NEUTRAL: NodeAssessment = { exposed: { best: false, worst: false }, delay: { best: Infinity, worst: Infinity } }
const UNKNOWN: NodeAssessment = { exposed: { best: false, worst: true }, delay: { best: Infinity, worst: 0 } }

/** Timelock roles that cannot start an action on their own. */
const CANNOT_PROPOSE = new Set(['CANCELLER_ROLE', 'EXECUTOR_ROLE'])

function union(parts: NodeAssessment[]): NodeAssessment {
  if (parts.length === 0) return NEUTRAL
  return {
    exposed: { best: parts.some((p) => p.exposed.best), worst: parts.some((p) => p.exposed.worst) },
    delay: { best: Math.min(...parts.map((p) => p.delay.best)), worst: Math.min(...parts.map((p) => p.delay.worst)) },
  }
}

/** t-th smallest value, or Infinity when fewer than t exist. */
function kth(values: number[], t: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  return t >= 1 && t <= sorted.length ? sorted[t - 1]! : Infinity
}

function threshold(parts: NodeAssessment[], t: number): NodeAssessment {
  return {
    exposed: {
      best: parts.filter((p) => p.exposed.best).length >= t,
      worst: parts.filter((p) => p.exposed.worst).length >= t,
    },
    delay: { best: kth(parts.map((p) => p.delay.best), t), worst: kth(parts.map((p) => p.delay.worst), t) },
  }
}

function delayed(a: NodeAssessment, seconds: number): NodeAssessment {
  return { exposed: a.exposed, delay: { best: a.delay.best + seconds, worst: a.delay.worst + seconds } }
}

export function assessNode(n: Node): NodeAssessment {
  const children = () => n.children.map(assessNode)
  // Role members that were not enumerated exhaustively may include anyone.
  const withUnlisted = (parts: NodeAssessment[]) =>
    n.memberSource === 'none' || n.memberSource === 'hints' ? [...parts, UNKNOWN] : parts

  switch (n.kind) {
    case 'eoa':
    case 'eoa-7702': {
      // EIP-7702 delegation adds code but the account's ECDSA key still signs for it.
      const exposed = n.exposure?.status === 'exposed'
      const unsure = !exposed && (n.exposure === undefined || n.exposure.unreadable.length > 0)
      return { exposed: { best: exposed, worst: exposed || unsure }, delay: { best: 0, worst: 0 } }
    }
    case 'renounced':
      return NEUTRAL
    case 'governor':
      // Token voting: no single key can act. Its own risks (large holders, vote buying) are outside this axis.
      return NEUTRAL
    case 'safe':
    case 'multisig-legacy':
      return threshold(children(), n.threshold ?? 1)
    case 'timelock': {
      const proposers = n.children.filter((c) => !CANNOT_PROPOSE.has(c.via ?? '')).map(assessNode)
      return delayed(union(withUnlisted(proposers)), n.minDelaySeconds ?? 0)
    }
    case 'timelock-compound':
      return delayed(union(children()), n.minDelaySeconds ?? 0)
    case 'ds-auth':
      return delayed(union(children()), n.minDelaySeconds ?? 0)
    case 'access-control':
      return union(withUnlisted(children()))
    case 'unknown-contract':
      // A cycle leads back to an ancestor whose paths are already counted.
      if (n.note === 'cycle') return NEUTRAL
      return n.children.length === 0 ? UNKNOWN : union(children())
    case 'set':
    case 'ownable':
    case 'l1-alias':
      return union(children())
    default:
      return UNKNOWN
  }
}

export type ExposureGrade = 'exposed' | 'possibly-exposed' | 'not-exposed'
export type DependenceGrade = 'instant' | 'short-delay' | 'delayed' | 'no-signer-path'

/** A delay of at least this long lets owners and the public notice and contest a forged action. */
export const CONTESTABLE_SECONDS = 48 * 3600

export function dependenceGrade(seconds: number): DependenceGrade {
  if (seconds === Infinity) return 'no-signer-path'
  if (seconds <= 0) return 'instant'
  return seconds < CONTESTABLE_SECONDS ? 'short-delay' : 'delayed'
}

export interface RoleAssessment {
  exposure: ExposureGrade
  /** Whether the best case gives the same exposure grade. */
  exposureCertain: boolean
  dependence: DependenceGrade
  dependenceCertain: boolean
  /** Fastest signer path, in seconds, worst case; null when there is none. */
  delaySeconds: number | null
}

export function assessRole(holder: Node): RoleAssessment {
  const a = assessNode(holder)
  const exposure: ExposureGrade = a.exposed.worst ? (a.exposed.best ? 'exposed' : 'possibly-exposed') : 'not-exposed'
  return {
    exposure,
    exposureCertain: a.exposed.best === a.exposed.worst,
    dependence: dependenceGrade(a.delay.worst),
    dependenceCertain: dependenceGrade(a.delay.best) === dependenceGrade(a.delay.worst),
    delaySeconds: Number.isFinite(a.delay.worst) ? a.delay.worst : null,
  }
}

/** Powers that can take everything: replace the code, mint, reassign every role, or run the chain. */
export const CRITICAL: ReadonlySet<Power> = new Set<Power>(['upgrade', 'mint', 'admin', 'chain'])

const EXPOSURE_ORDER: ExposureGrade[] = ['exposed', 'possibly-exposed', 'not-exposed']
const DEPENDENCE_ORDER: DependenceGrade[] = ['instant', 'short-delay', 'delayed', 'no-signer-path']

export interface TargetSummary {
  /** Worst grades over the critical roles; null when the target has none. */
  critical: { exposure: ExposureGrade; dependence: DependenceGrade } | null
  /** Worst grades over every role. */
  all: { exposure: ExposureGrade; dependence: DependenceGrade } | null
}

function worst(list: RoleAssessment[]) {
  if (list.length === 0) return null
  return {
    exposure: EXPOSURE_ORDER[Math.min(...list.map((r) => EXPOSURE_ORDER.indexOf(r.exposure)))]!,
    dependence: DEPENDENCE_ORDER[Math.min(...list.map((r) => DEPENDENCE_ORDER.indexOf(r.dependence)))]!,
  }
}

/** The weakest role decides: a protocol is as ready as its weakest path to a critical power. */
export function summarize(roles: { power: Power; assessment: RoleAssessment }[]): TargetSummary {
  return {
    critical: worst(roles.filter((r) => CRITICAL.has(r.power)).map((r) => r.assessment)),
    all: worst(roles.map((r) => r.assessment)),
  }
}

export function describeDelay(seconds: number | null): string {
  if (seconds === null) return 'no signer path'
  if (seconds === 0) return 'no delay'
  const h = seconds / 3600
  return h >= 48 ? `${+(h / 24).toFixed(1)} days` : `${+h.toFixed(1)} h`
}
