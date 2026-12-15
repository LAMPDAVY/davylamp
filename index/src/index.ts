// Davy Index scanner CLI.
//   bun run scan                 scan every target, print trees, write out/<id>.json
//   bun run scan usdc-ethereum   scan one target
//   bun run scan 0x...           resolve a single address on Ethereum
import { mkdir, writeFile } from 'node:fs/promises'
import { isAddress } from 'viem'
import { resolve } from './resolve'
import { render, scanTarget } from './scan'
import { TARGETS } from './targets'

async function main() {
  const arg = process.argv[2]
  if (arg && isAddress(arg)) {
    console.log(JSON.stringify(await resolve('ethereum', arg), null, 2))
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
