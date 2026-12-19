// Derive Davy Lamp target points off-chain, independently of the Solidity check in PointDerivation.sol.
//
//   bun contracts/script/derive-points.ts <beacon-hex> <chain-id>          print JSON for deployment
//   bun contracts/script/derive-points.ts --test                            write test/lamp/DerivedPoints.sol
//
// seed = keccak256(abi.encode(keccak256("davy.lamp.point.v1"), chainId, rungId, beacon))
// x_i  = uint256(keccak256(abi.encode(seed, i))) mod p, first i with x^3 + b a non-zero square; y = even root.
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { encodeAbiParameters, keccak256, toBytes, type Hex } from 'viem'

export interface Curve {
  name: string
  /** Armed rungs move threatLevel; warning rungs move only warningLevel. */
  tier: 'armed' | 'warning'
  level: number
  p: bigint
  n: bigint
  b: bigint
  gx: bigint
  gy: bigint
}

// Rung ids follow this order: the four armed rungs on SEC 2 v2 curves (same values as
// script/gen_bench_vectors.py, which checks them), then the two warning rungs on curves fixed by the public rule
// of script/gen-training-curves.ts at 112 and 128 bits (its --test run regenerates and compares them).
export const CURVES: Curve[] = [
  {
    name: 'Secp160k1',
    tier: 'armed',
    level: 1,
    p: 0xfffffffffffffffffffffffffffffffeffffac73n,
    n: 0x0100000000000000000001b8fa16dfab9aca16b6b3n,
    b: 7n,
    gx: 0x3b4c382ce37aa192a4019e763036f4f5dd4d7ebbn,
    gy: 0x938cf935318fdced6bc28286531733c3f03c4feen,
  },
  {
    name: 'Secp192k1',
    tier: 'armed',
    level: 2,
    p: 0xfffffffffffffffffffffffffffffffffffffffeffffee37n,
    n: 0xfffffffffffffffffffffffe26f2fc170f69466a74defd8dn,
    b: 3n,
    gx: 0xdb4ff10ec057e9ae26b07d0280b7f4341da5d1b1eae06c7dn,
    gy: 0x9b2f2f6d9c5628a7844163d015be86344082aa88d95e2f9dn,
  },
  {
    name: 'Secp224k1',
    tier: 'armed',
    level: 3,
    p: 0xfffffffffffffffffffffffffffffffffffffffffffffffeffffe56dn,
    n: 0x010000000000000000000000000001dce8d2ec6184caf0a971769fb1f7n,
    b: 5n,
    gx: 0xa1455b334df099df30fc28a169a467e9e47075a90f7e650eb6b7a45cn,
    gy: 0x7e089fed7fba344282cafbd6f7e319f7c0b0bd59e2ca4bdb556d61a5n,
  },
  {
    name: 'Secp256k1',
    tier: 'armed',
    level: 4,
    p: 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn,
    n: 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n,
    b: 7n,
    gx: 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
    gy: 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
  },
  {
    name: 'Warn112',
    tier: 'warning',
    level: 1,
    p: 0xffffffffffffffffffffffffff43n,
    n: 0x1000000000000010de73b2b8cd925n,
    b: 2n,
    gx: 0x2n,
    gy: 0xd9700600320e1e9a22803028f002n,
  },
  {
    name: 'Warn128',
    tier: 'warning',
    level: 2,
    p: 0xffffffffffffffffffffffffffffad47n,
    n: 0x10000000000000001e246bc1979c3bb07n,
    b: 7n,
    gx: 0x1n,
    gy: 0x1ad2390df1bdfe422d7411186179fb92n,
  },
]

const DOMAIN = keccak256(toBytes('davy.lamp.point.v1'))

function powmod(base: bigint, exp: bigint, mod: bigint): bigint {
  let r = 1n
  base %= mod
  while (exp > 0n) {
    if (exp & 1n) r = (r * base) % mod
    base = (base * base) % mod
    exp >>= 1n
  }
  return r
}

const isResidue = (a: bigint, p: bigint) => powmod(a, (p - 1n) / 2n, p) === 1n

/** Tonelli-Shanks square root modulo an odd prime, for a known quadratic residue. */
export function sqrtMod(a: bigint, p: bigint): bigint {
  if (p % 4n === 3n) return powmod(a, (p + 1n) / 4n, p)
  let q = p - 1n
  let s = 0n
  while (q % 2n === 0n) {
    q /= 2n
    s++
  }
  let z = 2n
  while (isResidue(z, p)) z++
  let m = s
  let c = powmod(z, q, p)
  let t = powmod(a, q, p)
  let r = powmod(a, (q + 1n) / 2n, p)
  while (t !== 1n) {
    let i = 0n
    let t2 = t
    while (t2 !== 1n) {
      t2 = (t2 * t2) % p
      i++
    }
    const b = powmod(c, 1n << (m - i - 1n), p)
    m = i
    c = (b * b) % p
    t = (t * c) % p
    r = (r * b) % p
  }
  return r
}

export function seed(beacon: Hex, chainId: bigint, rungId: number): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint8' }, { type: 'bytes32' }],
      [DOMAIN, chainId, rungId, beacon],
    ),
  )
}

export function derive(curve: Pick<Curve, 'name' | 'p' | 'b'>, s: Hex): { counter: number; x: bigint; y: bigint } {
  for (let i = 0; i < 64; i++) {
    const x = BigInt(keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [s, BigInt(i)]))) % curve.p
    const r = (x * x * x + curve.b) % curve.p
    if (r === 0n || !isResidue(r, curve.p)) continue
    let y = sqrtMod(r, curve.p)
    if ((y * y) % curve.p !== r) throw new Error(`${curve.name}: square root failed`)
    if (y & 1n) y = curve.p - y
    return { counter: i, x, y }
  }
  throw new Error(`${curve.name}: no point within 64 candidates`)
}

const hex = (v: bigint) => `0x${v.toString(16).padStart(64, '0')}`

function main() {
  const args = process.argv.slice(2)
  if (args[0] === '--test') {
    // Fixed inputs for the test suite: Foundry's default chain id and the randomness of drand quicknet
    // round 1000 (checked in script/drand-vectors.ts and on-chain in DrandQuicknet.t.sol).
    const beacon: Hex = '0xfe290beca10872ef2fb164d2aa4442de4566183ec51c56ff3cd603d930e54fdd'
    const chainId = 31337n
    const lines = [
      '// SPDX-License-Identifier: MIT',
      '// Generated by script/derive-points.ts --test. Do not edit.',
      'pragma solidity ^0.8.30;',
      '',
      'library DerivedPoints {',
      `    bytes32 internal constant BEACON = ${beacon};`,
      `    uint256 internal constant CHAIN_ID = ${chainId};`,
    ]
    CURVES.forEach((c, id) => {
      const d = derive(c, seed(beacon, chainId, id))
      lines.push(
        '',
        `    // rung ${id}: ${c.name}`,
        `    uint256 internal constant ${c.name.toUpperCase()}_COUNTER = ${d.counter};`,
        `    uint256 internal constant ${c.name.toUpperCase()}_QX = ${hex(d.x)};`,
        `    uint256 internal constant ${c.name.toUpperCase()}_QY = ${hex(d.y)};`,
      )
      // The warning curves are ours, not SEC 2's, so the tests need their parameters too.
      if (c.tier === 'warning') {
        for (const [k, v] of [['P', c.p], ['N', c.n], ['B', c.b], ['GX', c.gx], ['GY', c.gy]] as const) {
          lines.push(`    uint256 internal constant ${c.name.toUpperCase()}_${k} = ${hex(v)};`)
        }
      }
    })
    lines.push('}', '')
    const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'lamp', 'DerivedPoints.sol')
    writeFileSync(out, lines.join('\n'))
    console.log(`wrote ${out}`)
    return
  }
  const [beacon, chainId] = args
  if (!beacon || !chainId) {
    console.error('usage: derive-points.ts <beacon-hex> <chain-id> | --test')
    process.exit(1)
  }
  const points = CURVES.map((c, id) => ({ rungId: id, curve: c.name, ...derive(c, seed(beacon as Hex, BigInt(chainId), id)) }))
  console.log(JSON.stringify(points, (_, v) => (typeof v === 'bigint' ? hex(v) : v), 2))
}

if (import.meta.main) main()
