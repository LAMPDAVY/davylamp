// Davy Index scanner CLI.
//   bun run scan                 scan every target, print trees, write out/<id>.json
//   bun run scan usdc-ethereum   scan one target
//   bun run scan 0x...           resolve a single address on Ethereum
//   bun run scan robinhood:0x... resolve a single address on another chain
//   bun run scan assess          re-grade the saved out/*.json without network calls, print a table
//   bun run scan value [id]      add the value at risk to the saved out/<id>.json (see value.ts)
//   bun run scan disclose <dir>  write one private report per protocol into <dir> (see disclose.ts)
//   bun run scan score           score every saved target with method v0.1 (see score.ts and METHOD.md)
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { isAddress } from 'viem'
import { CHAIN_KEYS, type ChainKey } from './chains'
import { resolve } from './resolve'
import { axisLine, reassess, render, scanTarget } from './scan'
import { TARGETS } from './targets'
import { usd, valueAtRisk } from './value'
import { writePackets } from './disclose'
import { scoreTarget } from './score'

async function assessSaved() {
  const files = (await readdir('out')).filter((f) => f.endsWith('.json')).sort()
  const counts = { critical: 0, exposed: 0, instant: 0, both: 0 }
  for (const f of files) {
    const r = reassess(JSON.parse(await readFile(`out/${f}`, 'utf8')))
    await writeFile(`out/${f}`, JSON.stringify(r, null, 2) + '\n')
    const c = r.summary.critical
    console.log(`${r.id}: ${c ? `exposure ${c.exposure}, signature ${c.dependence}` : 'no critical roles'}`)
    for (const role of r.roles) console.log(`    ${role.role} (${role.power}): ${axisLine(role.assessment)}`)
    if (c) {
      counts.critical++
      if (c.exposure === 'exposed') counts.exposed++
      if (c.dependence === 'instant') counts.instant++
      if (c.exposure === 'exposed' && c.dependence === 'instant') counts.both++
    }
  }
  console.log(
    `\n${counts.critical} targets with critical roles: ${counts.exposed} exposed, ${counts.instant} instant, ${counts.both} both`,
  )
}

async function addValues(id: string | undefined) {
  const targets = id ? TARGETS.filter((t) => t.id === id) : TARGETS
  if (targets.length === 0) throw new Error(`unknown target: ${id}`)
  for (const t of targets) {
    const file = `out/${t.id}.json`
    const saved = JSON.parse(await readFile(file, 'utf8'))
    const v = await valueAtRisk(t.chain, t.address, t.value)
    await writeFile(file, JSON.stringify({ ...saved, valueAtRisk: v }, null, 2) + '\n')
    console.log(`${t.id}: ${usd(v.usd)}  ${v.basis}${v.note ? `, ${v.note}` : ''}`)
  }
}

async function main() {
  const arg = process.argv[2]
  if (arg === 'assess') return assessSaved()
  if (arg === 'value') return addValues(process.argv[3])
  if (arg === 'score') {
    const files = (await readdir('out')).filter((f) => f.endsWith('.json')).sort()
    for (const f of files) {
      const r = JSON.parse(await readFile(`out/${f}`, 'utf8'))
      const s = scoreTarget(r)
      console.log(`${String(s.score).padStart(3)} ${s.letter}${s.uncertain ? '?' : ' '} ${r.id}`)
    }
    return
  }
  if (arg === 'disclose') {
    const folder = process.argv[3]
    if (!folder) throw new Error('usage: scan disclose <folder>')
    for (const f of await writePackets(folder)) console.log(`wrote ${f}`)
    return
  }
  const [maybeChain, maybeAddress] = arg?.includes(':') ? arg.split(':') : ['ethereum', arg]
  if (maybeAddress && isAddress(maybeAddress)) {
    if (!CHAIN_KEYS.includes(maybeChain as ChainKey)) {
      console.error(`unknown chain: ${maybeChain}. Known: ${CHAIN_KEYS.join(', ')}`)
      process.exit(1)
    }
    console.log(JSON.stringify(await resolve(maybeChain as ChainKey, maybeAddress), null, 2))
    return
  }
  const targets = arg ? TARGETS.filter((t) => t.id === arg) : TARGETS
  if (targets.length === 0) {
    console.error(`unknown target: ${arg}. Known: ${TARGETS.map((t) => t.id).join(', ')}`)
    process.exit(1)
  }
  await mkdir('out', { recursive: true })
  for (const t of targets) {
    const result = await scanTarget(t)
    console.log(render(result) + '\n')
    await writeFile(`out/${t.id}.json`, JSON.stringify(result, null, 2) + '\n')
  }
}

if (import.meta.main) await main()
