// Generates the small curves of the Davy training ground (y^2 = x^3 + b over F_p, a = 0) and derives their
// target points.
//
//   bun script/gen-training-curves.ts            write script/training-curves.json (curves only, no points)
//   bun script/gen-training-curves.ts --test     also write test/training/TrainingVectors.sol for Foundry
//
// The curves are fixed by a public rule, so nobody can choose them: for each size b in BIT_SIZES, p is the
// largest prime below 2^b with p = 7 (mod 12), and the curve is y^2 = x^3 + c for the smallest c >= 1 whose
// group order N is prime, differs from p (not anomalous) and has an embedding degree above 20 (no MOV or
// Frey-Ruck transfer to a small finite field). G is the point with the smallest x >= 1 and an even y.
//
// p = 3 (mod 4) gives a closed-form square root; p = 1 (mod 3) makes the curve ordinary (for p = 2 (mod 3)
// every curve y^2 = x^3 + c is supersingular, with order p + 1). A prime N means the group is cyclic of prime
// order, so every point generates it and every beacon-derived target has a discrete log: no rung is unsolvable.
//
// Point counting uses complex multiplication. These curves have j = 0, so their Frobenius is an element of
// Z[w] (w a cube root of unity) of norm p. Cornacchia's algorithm gives p = x^2 + 3y^2, and the six twists
// have traces +-2x, +-(x + 3y) and +-(x - 3y). For a given c, the order is the one among the six candidates
// that sends a point to infinity; a prime candidate inside the Hasse interval that kills a non-zero point is
// the group order exactly. This is instant at any size, unlike baby-step giant-step.
//
// The target points are not chosen here either. They are derived from a drand round at deployment
// (script/training-config.ts), under the training domain tag, so nobody, us included, knows a key in advance.
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { encodeAbiParameters, keccak256, toBytes, type Hex } from 'viem'
import { CURVES, derive } from './derive-points'

/** Rung sizes. Rho costs about 2^(b/2) group operations: with the reference solver on a laptop, 16 to 48 bits
 *  fall in under a second, 56 in about 20 seconds and 64 in minutes; 72 to 96 need real compute (the classical
 *  record is 117). */
export const BIT_SIZES = [16, 24, 32, 40, 48, 56, 64, 72, 80, 88, 96]

export const TRAINING_DOMAIN = keccak256(toBytes('davy.training.point.v1'))

export interface TrainingCurve {
  name: string
  bits: number
  p: bigint
  n: bigint
  b: bigint
  gx: bigint
  gy: bigint
}

type Pt = { x: bigint; y: bigint } | null // null is the point at infinity

export function powmod(base: bigint, exp: bigint, mod: bigint): bigint {
  let r = 1n
  base %= mod
  if (base < 0n) base += mod
  while (exp > 0n) {
    if (exp & 1n) r = (r * base) % mod
    base = (base * base) % mod
    exp >>= 1n
  }
  return r
}

// Miller-Rabin with the first 24 primes as bases: deterministic below 3.3 * 10^24 with the first 13, and an
// error below 4^-24 beyond; the Rust verifier repeats the test independently.
const MR_BASES = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n, 41n, 43n, 47n, 53n, 59n, 61n, 67n, 71n, 73n, 79n, 83n, 89n]
export function isPrime(n: bigint): boolean {
  if (n < 2n) return false
  for (const p of MR_BASES) {
    if (n % p === 0n) return n === p
  }
  let d = n - 1n
  let s = 0n
  while ((d & 1n) === 0n) {
    d >>= 1n
    s++
  }
  outer: for (const a of MR_BASES) {
    let x = powmod(a, d, n)
    if (x === 1n || x === n - 1n) continue
    for (let i = 1n; i < s; i++) {
      x = (x * x) % n
      if (x === n - 1n) continue outer
    }
    return false
  }
  return true
}

export function isqrt(n: bigint): bigint {
  if (n < 2n) return n
  let x = n
  let y = (x + 1n) >> 1n
  while (y < x) {
    x = y
    y = (x + n / x) >> 1n
  }
  return x
}

function mod(a: bigint, m: bigint): bigint {
  const r = a % m
  return r < 0n ? r + m : r
}

/** Inverse modulo a prime by the extended Euclidean algorithm. */
function invmod(a: bigint, m: bigint): bigint {
  let [r0, r1] = [mod(a, m), m]
  let [s0, s1] = [1n, 0n]
  while (r1 !== 0n) {
    const q = r0 / r1
    ;[r0, r1] = [r1, r0 - q * r1]
    ;[s0, s1] = [s1, s0 - q * s1]
  }
  if (r0 !== 1n) throw new Error('not invertible')
  return mod(s0, m)
}

export function makeCurve(p: bigint, b: bigint) {
  const inv = (a: bigint) => invmod(a, p)
  function add(P: Pt, Q: Pt): Pt {
    if (P === null) return Q
    if (Q === null) return P
    if (P.x === Q.x && mod(P.y + Q.y, p) === 0n) return null
    const m =
      P.x === Q.x
        ? mod(3n * P.x * P.x, p) * inv(2n * P.y) % p
        : mod(Q.y - P.y, p) * inv(Q.x - P.x) % p
    const x = mod(m * m - P.x - Q.x, p)
    return { x, y: mod(m * (P.x - x) - P.y, p) }
  }
  function mul(k: bigint, P: Pt): Pt {
    let R: Pt = null
    let base = P
    while (k > 0n) {
      if (k & 1n) R = add(R, base)
      base = add(base, base)
      k >>= 1n
    }
    return R
  }
  return { p, b, add, mul }
}

/** Even square root of x^3 + b, or null when it is zero or not a square. p = 3 (mod 4). */
function liftX(p: bigint, b: bigint, x: bigint): bigint | null {
  const rhs = mod(x * x % p * x + b, p)
  if (rhs === 0n || powmod(rhs, (p - 1n) / 2n, p) !== 1n) return null
  let y = powmod(rhs, (p + 1n) / 4n, p)
  if ((y * y) % p !== rhs) return null
  if (y & 1n) y = p - y
  return y
}

function firstPoint(p: bigint, b: bigint): { x: bigint; y: bigint } {
  for (let x = 1n; x < p; x++) {
    const y = liftX(p, b, x)
    if (y !== null) return { x, y }
  }
  throw new Error('no point found')
}

/** Cornacchia: p = x^2 + 3y^2 for a prime p = 1 (mod 3). */
export function cornacchia3(p: bigint): { x: bigint; y: bigint } {
  // sqrt(-3) mod p by the p = 3 (mod 4) formula.
  let r = powmod(p - 3n, (p + 1n) / 4n, p)
  if ((r * r) % p !== p - 3n) throw new Error(`${p}: -3 is not a square`)
  if (r <= p / 2n) r = p - r
  let a = p
  let bb = r
  const limit = isqrt(p)
  while (bb > limit) {
    ;[a, bb] = [bb, a % bb]
  }
  const rest = p - bb * bb
  if (rest % 3n !== 0n) throw new Error(`${p}: Cornacchia failed`)
  const y = isqrt(rest / 3n)
  if (bb * bb + 3n * y * y !== p) throw new Error(`${p}: Cornacchia failed`)
  return { x: bb, y }
}

/** The six possible group orders of y^2 = x^3 + c over F_p, one per twist. */
export function candidateOrders(p: bigint): bigint[] {
  const { x, y } = cornacchia3(p)
  const traces = [2n * x, x + 3n * y, x - 3n * y]
  return traces.flatMap((t) => [p + 1n - t, p + 1n + t])
}

/** Embedding degree is above `max`: p^k != 1 (mod n) for every k <= max. */
export function embeddingDegreeAbove(p: bigint, n: bigint, max: number): boolean {
  let pk = 1n
  for (let k = 1; k <= max; k++) {
    pk = (pk * p) % n
    if (pk === 1n) return false
  }
  return true
}

function trainingPrimeBelow(bits: number, from: bigint): bigint {
  let p = from - mod(from - 7n, 12n)
  while (p > 0n && !isPrime(p)) p -= 12n
  if (p.toString(2).length !== bits) throw new Error(`no ${bits}-bit training prime`)
  return p
}

export function genCurve(bits: number): TrainingCurve {
  let p = trainingPrimeBelow(bits, (1n << BigInt(bits)) - 1n)
  for (let tries = 0; tries < 1000; tries++) {
    const hasse = 2n * isqrt(p) + 1n
    // Only a prime, non-anomalous candidate with a large embedding degree can qualify. If none of the six
    // does, no c works for this p, so move on without trying any curve.
    const good = candidateOrders(p).filter((n) => isPrime(n) && n !== p && embeddingDegreeAbove(p, n, 20))
    // The six twists are reached within the first few c, so 100 is far more than enough.
    for (let c = 1n; good.length > 0 && c < 100n; c++) {
      const curve = makeCurve(p, c)
      const P = firstPoint(p, c)
      // A prime n inside the Hasse interval with n * P = O for P != O is the group order itself.
      const order = good.find((n) => curve.mul(n, P) === null)
      if (order === undefined) continue
      if (order < p + 1n - hasse || order > p + 1n + hasse) throw new Error('order outside the Hasse interval')
      return { name: `Train${bits}`, bits, p, n: order, b: c, gx: P.x, gy: P.y }
    }
    p = trainingPrimeBelow(bits, p - 1n)
  }
  throw new Error(`no ${bits}-bit training curve`)
}

/** seed = keccak256(abi.encode(keccak256("davy.training.point.v1"), chainId, rungId, beacon)) */
export function trainingSeed(beacon: Hex, chainId: bigint, rungId: number): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint8' }, { type: 'bytes32' }],
      [TRAINING_DOMAIN, chainId, rungId, beacon],
    ),
  )
}

export function deriveTraining(c: TrainingCurve, beacon: Hex, chainId: bigint, rungId: number) {
  return derive(c, trainingSeed(beacon, chainId, rungId))
}

export function generate(): TrainingCurve[] {
  return BIT_SIZES.map((bits) => {
    const c = genCurve(bits)
    if (makeCurve(c.p, c.b).mul(c.n, { x: c.gx, y: c.gy }) !== null) {
      throw new Error(`${c.name}: n * G is not infinity`)
    }
    return c
  })
}

const hex = (v: bigint) => `0x${v.toString(16)}`

function writeJson(curves: TrainingCurve[]): string {
  const file = join(dirname(fileURLToPath(import.meta.url)), 'training-curves.json')
  const out = curves.map((c) => ({
    name: c.name,
    bits: c.bits,
    p: hex(c.p),
    n: hex(c.n),
    b: hex(c.b),
    gx: hex(c.gx),
    gy: hex(c.gy),
  }))
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n')
  return file
}

// Inputs for the Foundry tests: the randomness of drand quicknet round 1000 (checked in drand-vectors.ts
// and on-chain in DrandQuicknet.t.sol) and Foundry's default chain id, as in derive-points.ts --test.
const TEST_BEACON: Hex = '0xfe290beca10872ef2fb164d2aa4442de4566183ec51c56ff3cd603d930e54fdd'
const TEST_CHAIN_ID = 31337n

function writeTestVectors(curves: TrainingCurve[]): string {
  const w = (v: bigint) => `0x${v.toString(16).padStart(64, '0')}`
  const lines = [
    '// SPDX-License-Identifier: MIT',
    '// Generated by script/gen-training-curves.ts --test. Do not edit.',
    'pragma solidity ^0.8.30;',
    '',
    'library TrainingVectors {',
    `    bytes32 internal constant BEACON = ${TEST_BEACON};`,
    `    uint256 internal constant CHAIN_ID = ${TEST_CHAIN_ID};`,
    `    uint256 internal constant COUNT = ${curves.length};`,
  ]
  curves.forEach((c, id) => {
    // A test key with a known discrete log, fixed by the curve so the file is reproducible.
    const k = (BigInt(keccak256(toBytes(`davy.training.test-key.${c.name}`))) % (c.n - 1n)) + 1n
    const q = makeCurve(c.p, c.b).mul(k, { x: c.gx, y: c.gy })!
    const d = deriveTraining(c, TEST_BEACON, TEST_CHAIN_ID, id)
    const N = c.name.toUpperCase()
    lines.push(
      '',
      `    // rung ${id}: ${c.name}`,
      `    uint16 internal constant ${N}_BITS = ${c.bits};`,
      `    uint256 internal constant ${N}_P = ${w(c.p)};`,
      `    uint256 internal constant ${N}_N = ${w(c.n)};`,
      `    uint256 internal constant ${N}_B = ${w(c.b)};`,
      `    uint256 internal constant ${N}_GX = ${w(c.gx)};`,
      `    uint256 internal constant ${N}_GY = ${w(c.gy)};`,
      `    uint256 internal constant ${N}_K = ${w(k)};`,
      `    uint256 internal constant ${N}_QX = ${w(q.x)};`,
      `    uint256 internal constant ${N}_QY = ${w(q.y)};`,
      `    uint256 internal constant ${N}_COUNTER = ${d.counter};`,
      `    uint256 internal constant ${N}_DQX = ${w(d.x)};`,
      `    uint256 internal constant ${N}_DQY = ${w(d.y)};`,
    )
  })
  const fields = ['BITS', 'P', 'N', 'B', 'GX', 'GY', 'K', 'QX', 'QY', 'COUNTER', 'DQX', 'DQY']
  lines.push(
    '',
    '    struct V {',
    '        uint16 bits;',
    ...['p', 'n', 'b', 'gx', 'gy', 'k', 'qx', 'qy', 'counter', 'dqx', 'dqy'].map((f) => `        uint256 ${f};`),
    '    }',
    '',
    '    /// @dev Rung i: curve, a known key k with Q = k * G, and the point derived from BEACON on CHAIN_ID.',
    '    function get(uint256 i) internal pure returns (V memory) {',
    ...curves.map((c, id) => {
      const N = c.name.toUpperCase()
      return `        if (i == ${id}) return V(${fields.map((f) => `${N}_${f}`).join(', ')});`
    }),
    '        revert("no such rung");',
    '    }',
    '}',
    '',
  )
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'training', 'TrainingVectors.sol')
  writeFileSync(file, lines.join('\n'))
  return file
}

/** The lamp's warning curves come from the same rule at 112 and 128 bits. They are fixed in derive-points.ts;
 *  this regenerates them and fails if the two ever disagree. */
export function checkWarningCurves(): void {
  for (const w of CURVES.filter((c) => c.tier === 'warning')) {
    const bits = w.p.toString(2).length
    const g = genCurve(bits)
    const same = g.p === w.p && g.n === w.n && g.b === w.b && g.gx === w.gx && g.gy === w.gy
    if (!same) throw new Error(`${w.name} is not the curve the rule gives at ${bits} bits`)
    console.log(`${w.name}: matches the rule at ${bits} bits`)
  }
}

if (import.meta.main) {
  checkWarningCurves()
  const curves = generate()
  for (const c of curves) console.log(`${c.name}: p ${hex(c.p)}, b ${c.b}, n ${hex(c.n)}`)
  console.log(`wrote ${writeJson(curves)}`)
  if (process.argv.includes('--test')) console.log(`wrote ${writeTestVectors(curves)}`)
}
