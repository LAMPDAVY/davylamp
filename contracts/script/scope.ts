// Keeps the audit scope table honest. Recounts nSLOC (non-blank, non-comment lines) for every file the table in
// audit/README.md lists, and fails when a count or the total differs, or when a file in src/ is neither in the
// table nor named out of scope there.
//
//   bun script/scope.ts           check, exit 1 on any difference (CI runs this)
//   bun script/scope.ts --print   print the counts, to update the table by hand
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

const root = new URL('../..', import.meta.url).pathname
const contracts = join(root, 'contracts')
const audit = join(root, 'audit', 'README.md')

/** Non-blank lines once block and line comments are removed. */
export function nsloc(source: string): number {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '')
  return stripped.split('\n').filter((l) => l.replace(/\/\/.*$/, '').trim() !== '').length
}

export interface Row {
  files: string[]
  stated: number
}

/** Rows of the scope table: the files in the first cell and the stated count. A bare file name in a cell
 *  continues the folder of the path before it, as in `src/interfaces/IDavyLamp.sol`, `IDavyLampSignal.sol`. */
export function parseTable(markdown: string): { rows: Row[]; total: number; optional: number } {
  const rows: Row[] = []
  let total = NaN
  let optional = 0
  for (const line of markdown.split('\n')) {
    const total_ = /^\| \*\*Total\*\* \| \*\*(\d+)\*\*(?: \(\+(\d+)\))? \|/.exec(line)
    if (total_) {
      total = Number(total_[1])
      optional = Number(total_[2] ?? 0)
      continue
    }
    const m = /^\| (`[^|]+) \| (\d+) \|/.exec(line)
    if (!m) continue
    const files: string[] = []
    let folder = ''
    for (const [, p] of m[1]!.matchAll(/`([^`]+\.sol)`/g)) {
      const path = p!.includes('/') ? p! : join(folder, p!)
      folder = dirname(path)
      files.push(path)
    }
    rows.push({ files, stated: Number(m[2]) })
  }
  return { rows, total, optional }
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.sol') ? [p] : []
  })
}

if (import.meta.main) {
  const markdown = readFileSync(audit, 'utf8')
  const { rows, total, optional } = parseTable(markdown)
  const outOfScope = [
    ...(/\*\*Out of scope:\*\*([\s\S]*?)\n\n/.exec(markdown)?.[1] ?? '').matchAll(/`(src\/[^`]+\.sol)`/g),
  ].map((m) => m[1]!)
  const problems: string[] = []
  let inScope = 0
  let optionalCount = 0
  const listed = new Set<string>()
  for (const row of rows) {
    const counted = row.files.reduce((sum, f) => {
      listed.add(f)
      return sum + nsloc(readFileSync(join(contracts, f), 'utf8'))
    }, 0)
    if (process.argv.includes('--print')) console.log(`${String(counted).padStart(5)}  ${row.files.join(', ')}`)
    if (counted !== row.stated) problems.push(`${row.files.join(', ')}: table says ${row.stated}, sources have ${counted}`)
    // Rows outside src/ (the deployer script) are the optional part of the scope.
    if (row.files.every((f) => f.startsWith('script/'))) optionalCount += counted
    else inScope += counted
  }
  if (inScope !== total) problems.push(`total: table says ${total}, rows add up to ${inScope}`)
  if (optionalCount !== optional) problems.push(`optional: table says +${optional}, rows add up to +${optionalCount}`)
  for (const f of walk(join(contracts, 'src')).map((p) => p.slice(contracts.length + 1))) {
    if (!listed.has(f) && !outOfScope.includes(f)) problems.push(`${f}: neither in the scope table nor out of scope`)
  }
  if (problems.length) {
    for (const p of problems) console.error(p)
    process.exit(1)
  }
  console.log(`audit scope matches the sources: ${inScope} nSLOC in scope, +${optionalCount} optional`)
}
