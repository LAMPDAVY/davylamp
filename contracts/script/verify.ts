// Verifies the source of every contract the deploy scripts created, on each chain's explorer.
//
//   bun script/verify.ts            verify what is not verified yet
//   bun script/verify.ts --check    only report the status, submit nothing
//
// It reads the broadcast records Foundry wrote (broadcast/<script>/<chainId>/run-*.json), so it covers the lamp,
// relays, mirrors, training ground and example vault without a list to keep in step. For each CreateX deployment
// it recovers the init code from the transaction, finds the artifact whose creation code starts it, and takes the
// rest as the constructor arguments. Etherscan chains go through `forge verify-contract` (needs ETHERSCAN_API_KEY,
// one key for every chain on the v2 API); Blockscout chains go through the explorer's standard-input API.
//
// An Etherscan "similar match" counts as unverified: it shows another contract's constructor arguments, so a
// relay would show the wrong inbox. The builds have no metadata hash (bytecode_hash = "none"), so Blockscout
// reports a bytecode match, never a full one; that is the best these builds can get.
//
// If a local resolver blocks an explorer's domain, set DOH_URL (for example https://cloudflare-dns.com/dns-query)
// and the Blockscout requests resolve names over HTTPS.

import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { decodeFunctionData, parseAbi, type Hex } from "viem"

type Explorer = { kind: "etherscan" } | { kind: "blockscout"; url: string }

const EXPLORERS: Record<number, Explorer> = {
  1: { kind: "etherscan" },
  11155111: { kind: "etherscan" },
  42161: { kind: "etherscan" },
  421614: { kind: "etherscan" },
  8453: { kind: "etherscan" },
  84532: { kind: "etherscan" },
  4663: { kind: "blockscout", url: "https://explorer.chain.robinhood.com" },
  46630: { kind: "blockscout", url: "https://explorer.testnet.chain.robinhood.com" },
}

const CREATEX = "0xba5ed099633d3b313e4d5f7bdc1305d3c28ba5ed"
const createxAbi = parseAbi(["function deployCreate3(bytes32 salt, bytes initCode) payable returns (address)"])

type Artifact = { name: string; path: string; creation: string; compiler: string; license: string }
/** `artifact` is null when today's sources no longer build the deployed code (they changed since). */
type Target = { chainId: number; address: string; artifact: Artifact | null; args: string }

const root = new URL("..", import.meta.url).pathname
const checkOnly = process.argv.includes("--check")

function artifacts(): Artifact[] {
  const out: Artifact[] = []
  const outDir = join(root, "out")
  if (!existsSync(outDir)) throw new Error("no out/ directory: run `forge build` first")
  for (const dir of readdirSync(outDir)) {
    if (!dir.endsWith(".sol")) continue
    for (const file of readdirSync(join(outDir, dir))) {
      const a = JSON.parse(readFileSync(join(outDir, dir, file), "utf8"))
      const path: string | undefined = a.ast?.absolutePath
      const creation: string = (a.bytecode?.object ?? "").replace(/^0x/, "")
      if (!path?.startsWith("src/") || creation.length === 0) continue
      const source = readFileSync(join(root, path), "utf8")
      out.push({
        name: file.replace(/\.json$/, ""),
        path,
        creation,
        compiler: a.metadata?.compiler?.version ?? "",
        license: /SPDX-License-Identifier:\s*([^\s*]+)/.exec(source)?.[1] ?? "UNLICENSED",
      })
    }
  }
  return out
}

function targets(all: Artifact[]): Target[] {
  const seen = new Map<string, Target>()
  const broadcast = join(root, "broadcast")
  for (const script of readdirSync(broadcast)) {
    for (const chain of readdirSync(join(broadcast, script))) {
      const chainId = Number(chain)
      if (!EXPLORERS[chainId]) continue
      const dir = join(broadcast, script, chain)
      for (const file of readdirSync(dir).filter((f) => /^run-\d+\.json$/.test(f))) {
        const run = JSON.parse(readFileSync(join(dir, file), "utf8"))
        const ok = new Set(
          (run.receipts ?? []).filter((r: any) => r.status === "0x1").map((r: any) => r.transactionHash),
        )
        for (const tx of run.transactions ?? []) {
          if (!ok.has(tx.hash) || tx.transaction?.to?.toLowerCase() !== CREATEX) continue
          const created = (tx.additionalContracts ?? []).find((c: any) => c.transactionType === "CREATE")
          if (!created) continue
          const { args } = decodeFunctionData({ abi: createxAbi, data: tx.transaction.input as Hex })
          const init = (args[1] as string).replace(/^0x/, "")
          const artifact = all.find((a) => init.startsWith(a.creation)) ?? null
          const address = created.address as string
          seen.set(`${chainId}:${address.toLowerCase()}`, {
            chainId,
            address,
            artifact,
            args: artifact ? init.slice(artifact.creation.length) : '',
          })
        }
      }
    }
  }
  return [...seen.values()]
}

function curl(args: string[]): string {
  const doh = process.env.DOH_URL ? ["--doh-url", process.env.DOH_URL] : []
  const r = spawnSync("curl", ["-s", "-m", "120", ...doh, ...args], { encoding: "utf8" })
  if (r.status !== 0) throw new Error(`curl exited ${r.status}`)
  return r.stdout
}

async function isVerified(t: Target): Promise<boolean> {
  const ex = EXPLORERS[t.chainId]!
  if (ex.kind === "etherscan") {
    const key = process.env.ETHERSCAN_API_KEY
    if (!key) throw new Error("ETHERSCAN_API_KEY is not set")
    const url =
      `https://api.etherscan.io/v2/api?chainid=${t.chainId}&module=contract&action=getsourcecode` +
      `&address=${t.address}&apikey=${key}`
    const r = (await (await fetch(url)).json()) as any
    const info = r.result?.[0]
    return Boolean(info?.ContractName) && !info?.SimilarMatch
  }
  const d = JSON.parse(curl([`${ex.url}/api/v2/smart-contracts/${t.address}`]) || "{}")
  return d.is_verified === true
}

function verify(target: Target): void {
  if (!target.artifact) throw new Error("no artifact builds this contract's code")
  const t = { ...target, artifact: target.artifact }
  const ex = EXPLORERS[t.chainId]!
  const id = `${t.artifact.path}:${t.artifact.name}`
  if (ex.kind === "etherscan") {
    const r = spawnSync(
      "forge",
      [
        "verify-contract", t.address, id,
        "--chain-id", String(t.chainId),
        "--compilation-profile", "default",
        "--constructor-args", `0x${t.args}`,
        "--skip-is-verified-check", "--watch",
      ],
      { cwd: root, encoding: "utf8", env: process.env },
    )
    const out = `${r.stdout}${r.stderr}`
    if (!/Pass - Verified|successfully verified/.test(out)) throw new Error(out.trim().split("\n").slice(-3).join(" "))
    return
  }
  const std = spawnSync(
    "forge",
    ["verify-contract", t.address, id, "--compilation-profile", "default", "--show-standard-json-input"],
    { cwd: root, encoding: "utf8" },
  )
  if (std.status !== 0) throw new Error(std.stderr.trim())
  const file = join(process.env.TMPDIR ?? "/tmp", `davy-verify-${t.artifact.name}.json`)
  writeFileSync(file, std.stdout)
  const reply = curl([
    "-X", "POST", `${ex.url}/api/v2/smart-contracts/${t.address}/verification/via/standard-input`,
    "--form-string", `compiler_version=v${t.artifact.compiler}`,
    "--form-string", `contract_name=${t.artifact.name}`,
    "--form-string", `license_type=${t.artifact.license.toLowerCase() === "mit" ? "mit" : "none"}`,
    "--form-string", "autodetect_constructor_args=false",
    "--form-string", `constructor_args=${t.args}`,
    "-F", `files[0]=@${file};type=application/json`,
  ])
  if (!/verification started/i.test(reply)) throw new Error(reply.trim())
}

const list = targets(artifacts())
let failed = 0
for (const t of list) {
  const label = `${t.chainId} ${t.artifact?.name ?? 'contract'} ${t.address}`
  try {
    if (await isVerified(t)) {
      console.log(`verified   ${label}${t.artifact ? '' : ' (sources changed since; it was verified from the commit it was built from)'}`)
      continue
    }
    if (!t.artifact) {
      console.log(`failed     ${label}: today's sources do not build its code; verify it from the commit it was built from`)
      failed++
      continue
    }
    if (checkOnly) {
      console.log(`unverified ${label}`)
      failed++
      continue
    }
    verify(t)
    console.log(`submitted  ${label}`)
  } catch (e) {
    console.log(`failed     ${label}: ${(e as Error).message}`)
    failed++
  }
}
if (failed > 0) process.exit(1)
