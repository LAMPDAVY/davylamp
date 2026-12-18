// Read and claim rungs of a deployed Davy training ground.
//
//   bun script/training-claim.ts status [--network testnet]          every rung: size, solved, solver
//   bun script/training-claim.ts params <rung> [--network testnet]   the davy-solve command for that rung
//   bun script/training-claim.ts claim <rung> <key> [--network testnet]
//
// `claim` checks k * G = Q locally first, so a wrong key costs no gas, then commits, waits for a later block
// and reveals. It signs with TRAINING_PRIVATE_KEY (a throwaway testnet key; it only needs gas). The RPC comes
// from SEPOLIA_RPC_URL (or ETH_RPC_URL on mainnet), with a public endpoint as a fallback.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  encodeAbiParameters,
  parseAbi,
  toHex,
  type Address,
  type Hex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { mainnet, sepolia } from 'viem/chains'
import { makeCurve } from './gen-training-curves'

export const TRAINING_ABI = parseAbi([
  'function rungCount() view returns (uint256)',
  'function solvedCount() view returns (uint64)',
  'function rung(uint8 rungId) view returns (((uint16 bits, (uint256 p, uint256 n, uint256 b, uint256 gx, uint256 gy) curve, uint256 counter, uint256 qx, uint256 qy) config, bool solved, uint64 solvedBlock, address solver))',
  'function commitmentOf(uint8 rungId, uint256 k, address solver, bytes32 salt) view returns (bytes32)',
  'function commitments(bytes32 commitment) view returns (uint64)',
  'function commit(bytes32 commitment)',
  'function reveal(uint8 rungId, uint256 k, bytes32 salt)',
  'event RungSolved(uint8 indexed rungId, uint16 bits, address indexed solver, uint64 solvedBlock)',
])

const here = dirname(fileURLToPath(import.meta.url))

function setup(network: string) {
  const cfg = JSON.parse(readFileSync(join(here, '..', 'deployments', `training.${network}.json`), 'utf8')) as {
    chainId: number
    explorer: string
    training: { address: Address }
  }
  const chain = cfg.chainId === 1 ? mainnet : sepolia
  const url =
    (cfg.chainId === 1 ? process.env.ETH_RPC_URL : process.env.SEPOLIA_RPC_URL) ||
    (cfg.chainId === 1 ? 'https://ethereum-rpc.publicnode.com' : 'https://ethereum-sepolia-rpc.publicnode.com')
  const client = createPublicClient({ chain, transport: http(url) })
  return { cfg, chain, url, client, address: cfg.training.address }
}

type Rung = Awaited<ReturnType<typeof readRung>>
async function readRung(client: ReturnType<typeof setup>['client'], address: Address, id: number) {
  return client.readContract({ address, abi: TRAINING_ABI, functionName: 'rung', args: [id] })
}

const h = (v: bigint) => `0x${v.toString(16)}`

export function solverCommand(r: Rung): string {
  const c = r.config.curve
  return [
    'davy-solve',
    `--p ${h(c.p)} --n ${h(c.n)} --b ${h(c.b)}`,
    `--gx ${h(c.gx)} --gy ${h(c.gy)}`,
    `--qx ${h(r.config.qx)} --qy ${h(r.config.qy)}`,
  ].join(' ')
}

export function keyMatches(r: Rung, k: bigint): boolean {
  const c = r.config.curve
  if (k <= 0n || k >= c.n) return false
  const q = makeCurve(c.p, c.b).mul(k, { x: c.gx, y: c.gy })
  return q !== null && q.x === r.config.qx && q.y === r.config.qy
}

async function status(network: string) {
  const { client, address, cfg } = setup(network)
  const count = Number(await client.readContract({ address, abi: TRAINING_ABI, functionName: 'rungCount' }))
  console.log(`training ground ${address} on chain ${cfg.chainId}`)
  for (let id = 0; id < count; id++) {
    const r = await readRung(client, address, id)
    const state = r.solved ? `solved by ${r.solver} at block ${r.solvedBlock}` : 'open'
    console.log(`rung ${String(id).padStart(2)}  ${String(r.config.bits).padStart(3)} bits  ${state}`)
  }
}

async function params(network: string, id: number) {
  const { client, address } = setup(network)
  const r = await readRung(client, address, id)
  if (r.solved) console.error(`rung ${id} is already solved by ${r.solver}`)
  console.log(solverCommand(r))
}

async function claim(network: string, id: number, k: bigint) {
  const pk = process.env.TRAINING_PRIVATE_KEY as Hex | undefined
  if (!pk) throw new Error('set TRAINING_PRIVATE_KEY to a testnet key with a little ETH for gas')
  const { client, address, chain, url, cfg } = setup(network)
  const account = privateKeyToAccount(pk)
  const wallet = createWalletClient({ account, chain, transport: http(url) })
  const r = await readRung(client, address, id)
  if (r.solved) throw new Error(`rung ${id} is already solved by ${r.solver}`)
  if (!keyMatches(r, k)) throw new Error(`k * G is not rung ${id}'s point: not sending anything`)

  // The salt only has to be unpredictable until the reveal; the commitment also names the solver.
  const salt = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [toHex(crypto.getRandomValues(new Uint8Array(32))), BigInt(Date.now())]))
  const commitment = await client.readContract({
    address,
    abi: TRAINING_ABI,
    functionName: 'commitmentOf',
    args: [id, k, account.address, salt],
  })
  console.log(`solver ${account.address}, salt ${salt}`)
  const commitTx = await wallet.writeContract({ address, abi: TRAINING_ABI, functionName: 'commit', args: [commitment] })
  const commitReceipt = await client.waitForTransactionReceipt({ hash: commitTx })
  if (commitReceipt.status !== 'success') throw new Error(`commit reverted: ${commitTx}`)
  console.log(`commit  ${cfg.explorer}/tx/${commitTx} (block ${commitReceipt.blockNumber})`)

  // The reveal must land in a later block than the commit.
  while ((await client.getBlockNumber()) <= commitReceipt.blockNumber) await new Promise((r) => setTimeout(r, 3000))
  const revealTx = await wallet.writeContract({ address, abi: TRAINING_ABI, functionName: 'reveal', args: [id, k, salt] })
  const revealReceipt = await client.waitForTransactionReceipt({ hash: revealTx })
  if (revealReceipt.status !== 'success') throw new Error(`reveal reverted: ${revealTx}`)
  console.log(`reveal  ${cfg.explorer}/tx/${revealTx} (block ${revealReceipt.blockNumber})`)
  console.log(`rung ${id} (${r.config.bits} bits) solved by ${account.address}`)
}

async function main() {
  const args = process.argv.slice(2)
  const ni = args.indexOf('--network')
  const network = ni >= 0 ? args[ni + 1]! : 'testnet'
  const pos = ni >= 0 ? args.filter((_, i) => i !== ni && i !== ni + 1) : args
  const [cmd, a, b] = pos
  if (cmd === 'status') return status(network)
  if (cmd === 'params' && a !== undefined) return params(network, Number(a))
  if (cmd === 'claim' && a !== undefined && b !== undefined) return claim(network, Number(a), BigInt(b))
  console.error('usage: training-claim.ts status | params <rung> | claim <rung> <key>  [--network testnet]')
  process.exit(2)
}

if (import.meta.main) await main()
