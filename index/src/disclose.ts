// Private disclosure packets: one Markdown report per protocol, built from the saved scan (out/*.json), for
// the protocol's security team before anything is published. The reports are not part of this repository;
// pass the folder to write them to.
//
//   bun run scan disclose <folder>
//
// Each report says what the scan found and what the protocol can change today. It reads only the saved scan,
// so it can be rebuilt offline and matches the JSON a protocol can reproduce with the open scanner.
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CRITICAL, describeDelay, type RoleAssessment } from './assess'
import type { Node } from './resolve'
import type { RoleResult, TargetResult } from './scan'
import { scoreTarget } from './score'
import { usd } from './value'

/** The universe grouped by who can act on the findings. */
export const PROTOCOLS: { id: string; name: string; targets: string[] }[] = [
  { id: 'circle', name: 'Circle (USDC)', targets: ['usdc-ethereum', 'usdc-arbitrum', 'usdc-base'] },
  { id: 'tether', name: 'Tether (USDT)', targets: ['usdt-ethereum'] },
  { id: 'usdt0', name: 'USDT0', targets: ['usdt0-arbitrum'] },
  { id: 'sky', name: 'Sky (USDS)', targets: ['usds-ethereum'] },
  { id: 'ethena', name: 'Ethena (USDe)', targets: ['usde-ethereum'] },
  { id: 'paxos', name: 'Paxos (PYUSD)', targets: ['pyusd-ethereum'] },
  { id: 'wbtc', name: 'WBTC (BitGo)', targets: ['wbtc-ethereum'] },
  { id: 'coinbase', name: 'Coinbase (cbBTC)', targets: ['cbbtc-ethereum', 'cbbtc-base'] },
  { id: 'aave', name: 'Aave', targets: ['aave-v3-ethereum'] },
  { id: 'compound', name: 'Compound', targets: ['compound-v3-usdc-ethereum'] },
  { id: 'morpho', name: 'Morpho', targets: ['morpho-blue-ethereum'] },
  { id: 'uniswap', name: 'Uniswap', targets: ['uniswap-v3-ethereum'] },
  { id: 'eigenlayer', name: 'EigenLayer', targets: ['eigenlayer-ethereum'] },
  { id: 'arbitrum', name: 'Arbitrum One', targets: ['arbitrum-one-l1', 'arbitrum-one-l2'] },
  { id: 'base', name: 'Base', targets: ['base-l1'] },
  { id: 'robinhood', name: 'Robinhood Chain', targets: ['robinhood-chain-l2'] },
]

export interface KeyCount {
  keys: number
  exposed: number
}

/** Externally owned accounts at the ends of a control tree, and how many have revealed their public key. */
export function countKeys(n: Node, seen = new Set<string>()): KeyCount {
  const id = `${n.chain}:${n.address}`
  if (seen.has(id)) return { keys: 0, exposed: 0 }
  seen.add(id)
  if (n.exposure) return { keys: 1, exposed: n.exposure.status === 'exposed' ? 1 : 0 }
  return n.children.reduce(
    (acc, c) => {
      const k = countKeys(c, seen)
      return { keys: acc.keys + k.keys, exposed: acc.exposed + k.exposed }
    },
    { keys: 0, exposed: 0 },
  )
}

const KIND: Record<string, string> = {
  eoa: 'a single key',
  safe: 'a Safe multisig',
  'multisig-legacy': 'a multisig wallet',
  timelock: 'a timelock',
  'timelock-compound': 'a timelock',
  governor: 'token governance',
  'ds-auth': 'a ds-auth authority',
  'access-control': 'an AccessControl role',
  ownable: 'an owned contract',
  'l1-alias': 'a contract on Ethereum, through the rollup',
  set: 'any one of several holders',
  'unknown-contract': 'a contract the scanner could not read',
}

/** One line on who holds a role, from the top of its tree. */
export function holderLine(n: Node): string {
  let s = KIND[n.kind] ?? n.kind
  if (n.threshold !== undefined) s += `, ${n.threshold} of ${n.children.length}`
  if (n.minDelaySeconds !== undefined) s += `, delay ${describeDelay(n.minDelaySeconds)}`
  return `${s} (\`${n.address}\`${n.chain ? ` on ${n.chain}` : ''})`
}

/** What the protocol could change now, from the grades alone. Post-quantum signatures are not needed for any. */
export function fixes(role: RoleResult): string[] {
  const a: RoleAssessment = role.assessment
  const out: string[] = []
  // One key at the end of the path, whether held directly or through an owned contract.
  if (countKeys(role.holder).keys === 1 && a.exposure !== 'not-exposed') {
    out.push('Move the role from a single key to a multisig of keys that have never signed, or behind a timelock.')
  } else if (a.exposure !== 'not-exposed') {
    out.push(
      'Some keys on this path have already signed on-chain. Signers that rotate to fresh keys reduce the exposure until those keys sign; a post-quantum co-signer removes it.',
    )
  }
  // Only for powers that can take everything: a pause or freeze role is meant to act fast, and a delay in
  // front of it would defeat its purpose.
  if (CRITICAL.has(role.power) && (a.dependence === 'instant' || a.dependence === 'short-delay')) {
    out.push(
      'Put a delay of at least 48 hours, which others can see and cancel, in front of the role (an OpenZeppelin timelock, or a Zodiac Delay module on a Safe). A delay protects against a forged signature whether or not the key was exposed before.',
    )
  }
  return out
}

const grade = (a: RoleAssessment) =>
  `exposure **${a.exposure}**${a.exposureCertain ? '' : ' (worst case)'}, signature dependence **${a.dependence}**${a.dependenceCertain ? '' : ' (worst case)'}, fastest signer path ${describeDelay(a.delaySeconds)}`

/** A critical power, unless the value at risk found the roles cannot move user funds (Morpho Blue, Uniswap v3). */
export function takesEverything(r: TargetResult, role: RoleResult): boolean {
  return CRITICAL.has(role.power) && r.valueAtRisk?.basis !== 'none'
}

export function renderTarget(r: TargetResult): string {
  const lines: string[] = []
  lines.push(`### ${r.name} on ${r.chain} (\`${r.id}\`)`, '')
  lines.push(`Contract \`${r.address}\`, scanned at block ${r.blockNumber} (${r.scannedAt}).`)
  const s = scoreTarget(r)
  lines.push(
    `Score (method ${s.method}): **${s.score}, ${s.letter}**${s.uncertain ? ' (a deciding grade is a worst case)' : ''}. How it is computed: https://github.com/LAMPDAVY/davylamp/blob/main/index/METHOD.md`,
  )
  const v = r.valueAtRisk
  if (v) {
    lines.push(
      v.usd === null
        ? `Value at risk: none counted. ${v.source.charAt(0).toUpperCase()}${v.source.slice(1)}.`
        : `Value at risk: ${usd(v.usd)}${v.note ? ` (${v.note})` : ''}. Source: ${v.source}.`,
    )
  }
  lines.push('')
  for (const role of r.roles) {
    const k = countKeys(role.holder)
    const limited = CRITICAL.has(role.power) && !takesEverything(r, role)
    lines.push(
      `- **${role.role}** (${role.power}${takesEverything(r, role) ? ', can take everything' : limited ? ', cannot move user funds' : ''})`,
    )
    lines.push(`  - Held by ${holderLine(role.holder)}.`)
    lines.push(`  - ${k.keys} key${k.keys === 1 ? '' : 's'} at the end of the path, ${k.exposed} with a public key already on-chain.`)
    lines.push(`  - ${grade(role.assessment)}.`)
    for (const f of fixes(role)) lines.push(`  - Today: ${f}`)
  }
  return lines.join('\n')
}

export function renderPacket(name: string, results: TargetResult[], notes?: string): string {
  const critical = results.flatMap((r) => r.roles.filter((x) => takesEverything(r, x)))
  const exposed = critical.filter((x) => x.assessment.exposure === 'exposed').length
  const instant = critical.filter((x) => x.assessment.dependence === 'instant').length
  return [
    `# Davy Index: ${name}`,
    '',
    'Private, for your security team. Not published. Generated from the saved scan by `index/src/disclose.ts`.',
    '',
    '## Summary',
    '',
    critical.length === 0
      ? 'No role we found can move user funds; the roles below are listed for completeness.'
      : `${critical.length} role${critical.length === 1 ? '' : 's'} that can take everything (upgrade, mint, admin or chain ownership); in ${exposed}, keys whose public key is already on-chain can act; in ${instant}, ECDSA signatures can act with no delay.`,
    '',
    'Neither is a vulnerability today. Both describe what happens once a quantum computer can derive a private key from a public key: an exposed key can be broken at leisure, and any key can be broken from a signature waiting in the mempool if the machine is fast enough. A delay others can cancel protects against both.',
    '',
    ...(notes ? ['## Notes from us', '', notes.trim(), ''] : []),
    '## Findings',
    '',
    ...results.map(renderTarget).flatMap((t) => [t, '']),
    '## How to check',
    '',
    'Everything comes from public chain data. `git clone https://github.com/LAMPDAVY/davylamp && cd davylamp/index && bun install && bun run scan <target id>` rebuilds each finding, with the target id shown in brackets after each heading. The method is in the Davy whitepaper (https://davylamp.pages.dev/whitepaper#index).',
    '',
    '## What we ask',
    '',
    '- Corrections: a role we read wrong, a holder we could not resolve, a key that is cold or a delay we missed.',
    '- Anything off-chain we cannot see, such as how fast you can rotate keys. We will mark it as self-reported.',
    '- Whether you plan changes we should reflect before publication.',
    '',
  ].join('\n')
}

export async function writePackets(folder: string, outDir = 'out'): Promise<string[]> {
  await mkdir(folder, { recursive: true })
  const written: string[] = []
  for (const p of PROTOCOLS) {
    const results: TargetResult[] = []
    for (const id of p.targets) results.push(JSON.parse(await readFile(join(outDir, `${id}.json`), 'utf8')))
    // Hand-written notes for one protocol (a change since an earlier scan, context) live next to the packets in
    // notes/<id>.md, so regenerating keeps them.
    const notesFile = join(folder, 'notes', `${p.id}.md`)
    const notes = existsSync(notesFile) ? await readFile(notesFile, 'utf8') : undefined
    const file = join(folder, `${p.id}.md`)
    await writeFile(file, renderPacket(p.name, results, notes))
    written.push(file)
  }
  return written
}
