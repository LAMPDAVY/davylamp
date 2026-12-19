// Freezes the inputs of a Davy deployment and predicts every address, before anything is sent.
//
//   bun script/deploy-config.ts <testnet|mainnet> --round <drand round> --deployer <address> [--dry-run]
//
// Fetches the drand quicknet round (or uses a known one offline), verifies its signature with
// @noble/curves, derives the four target points for the Ethereum chain id, predicts the CreateX CREATE3
// addresses of the lamp, one relay per L2 and the mirror (the same address on every L2), and writes:
//   contracts/deployments/<network>.json   inputs and predicted addresses, read by script/Deploy.s.sol
//   keeper/deployments/<network>.json      the keeper's view of the same deployment
// Publish the first file before deploying: anyone can recompute it from the round and the deployer.
// --dry-run writes contracts/deployments/<network>.dry-run.json only, for test/deploy/DeployDryRun.t.sol,
// and leaves the keeper's file alone.
//
// Salts are permissioned (deployer address, then 0x00, then a label), so only the deployer can take these
// addresses, and they are the same on every chain.
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bls12_381 } from '@noble/curves/bls12-381.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import {
  concat,
  encodeAbiParameters,
  getAddress,
  getContractAddress,
  isAddress,
  keccak256,
  pad,
  toHex,
  type Address,
  type Hex,
} from 'viem'
import { CURVES, derive, seed } from './derive-points'
import { encG1, G1, QUICKNET, ROUNDS, roundMessage, sigs } from './drand-vectors'

export const CREATEX: Address = '0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed'
/** CreateX's CREATE3 proxy init code hash. */
const PROXY_INIT_HASH = keccak256('0x67363d3d37363d34f03d5260086018f3')

const ZERO: Address = '0x0000000000000000000000000000000000000000'

interface TargetDef {
  name: string
  chainId: number
  /** Rollup family: Arbitrum Nitro (retryable tickets through the Inbox) or OP Stack (CrossDomainMessenger). */
  kind: 'arbitrum' | 'op'
  /** Arbitrum: Delayed Inbox on the parent chain, verified on-chain: inbox.bridge().rollup().chainId() == chainId. */
  inbox: Address
  /** OP Stack: L1CrossDomainMessenger, verified on-chain both ways: its OTHER_MESSENGER() is the L2 predeploy
   *  0x4200…0007, and the L2 messenger's OTHER_MESSENGER() is this address. */
  messenger: Address
  rpcEnv: string
  explorer: string
}

interface NetworkDef {
  l1ChainId: number
  l1Explorer: string
  targets: TargetDef[]
}

export const NETWORKS: Record<string, NetworkDef> = {
  testnet: {
    l1ChainId: 11155111,
    l1Explorer: 'https://sepolia.etherscan.io',
    targets: [
      {
        name: 'Arbitrum Sepolia',
        chainId: 421614,
        kind: 'arbitrum',
        inbox: '0xaAe29B0366299461418F5324a79Afc425BE5ae21',
        messenger: ZERO,
        rpcEnv: 'ARBITRUM_SEPOLIA_RPC_URL',
        explorer: 'https://sepolia.arbiscan.io',
      },
      {
        name: 'Robinhood Chain testnet',
        chainId: 46630,
        kind: 'arbitrum',
        inbox: '0xF2939afA86F6f933A3CE17fCAB007907B6b0B7a4',
        messenger: ZERO,
        rpcEnv: 'ROBINHOOD_TESTNET_RPC_URL',
        explorer: 'https://explorer.testnet.chain.robinhood.com',
      },
      {
        name: 'Base Sepolia',
        chainId: 84532,
        kind: 'op',
        inbox: ZERO,
        messenger: '0xC34855F4De64F1840e5686e64278da901e261f20',
        rpcEnv: 'BASE_SEPOLIA_RPC_URL',
        explorer: 'https://sepolia.basescan.org',
      },
    ],
  },
  mainnet: {
    l1ChainId: 1,
    l1Explorer: 'https://etherscan.io',
    targets: [
      {
        name: 'Arbitrum One',
        chainId: 42161,
        kind: 'arbitrum',
        inbox: '0x4Dbd4fc535Ac27206064B68FfCf827b0A60BAB3f',
        messenger: ZERO,
        rpcEnv: 'ARBITRUM_RPC_URL',
        explorer: 'https://arbiscan.io',
      },
      {
        name: 'Robinhood Chain',
        chainId: 4663,
        kind: 'arbitrum',
        inbox: '0x1A07cc4BD17E0118BdB54D70990D2158AbAD7a2D',
        messenger: ZERO,
        rpcEnv: 'ROBINHOOD_RPC_URL',
        explorer: 'https://explorer.chain.robinhood.com',
      },
      {
        name: 'Base',
        chainId: 8453,
        kind: 'op',
        inbox: ZERO,
        messenger: '0x866E82a600A1414e583f7F13623F1aC5d58b0Afa',
        rpcEnv: 'BASE_RPC_URL',
        explorer: 'https://basescan.org',
      },
    ],
  },
}

/** Permissioned CreateX salt: deployer, then 0x00 (no cross-chain redeploy protection), then an 11-byte label. */
export function salt(deployer: Address, label: string): Hex {
  const bytes = new TextEncoder().encode(label)
  if (bytes.length > 11) throw new Error(`salt label too long: ${label}`)
  return concat([deployer, '0x00', pad(toHex(bytes), { size: 11, dir: 'right' })])
}

/** CreateX's address for deployCreate3(salt) sent by `deployer`, as CreateX computes it. */
export function create3Address(deployer: Address, s: Hex): Address {
  const guarded = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], [pad(deployer), s]))
  const proxy = getContractAddress({ opcode: 'CREATE2', from: CREATEX, salt: guarded, bytecodeHash: PROXY_INIT_HASH })
  return getContractAddress({ opcode: 'CREATE', from: proxy, nonce: 1n })
}

export async function fetchRound(round: bigint): Promise<string> {
  const known = ROUNDS.find((r) => r.round === round)
  if (known) return known.signature
  const res = await fetch(`https://api.drand.sh/${QUICKNET.chainHash}/public/${round}`)
  if (!res.ok) throw new Error(`drand round ${round}: HTTP ${res.status} (not published yet?)`)
  return ((await res.json()) as { signature: string }).signature
}

const hex = (v: bigint) => `0x${v.toString(16).padStart(64, '0')}`

export async function build(network: string, round: bigint, deployer: Address) {
  const net = NETWORKS[network]
  if (!net) throw new Error(`network must be one of ${Object.keys(NETWORKS).join(', ')}`)
  const compressed = await fetchRound(round)
  const sig = G1.fromHex(compressed)
  const pk = bls12_381.G2.Point.fromHex(QUICKNET.publicKey)
  if (!sigs.verify(sig, sigs.hash(roundMessage(round), QUICKNET.dst), pk)) {
    throw new Error(`drand round ${round}: signature does not verify against quicknet`)
  }
  const beacon = `0x${bytesToHex(sha256(hexToBytes(compressed)))}` as Hex
  const rungs = CURVES.map((c, id) => {
    const d = derive(c, seed(beacon, BigInt(net.l1ChainId), id))
    return {
      curve: c.name,
      bits: c.p.toString(2).length,
      tier: c.tier === 'armed' ? 1 : 0, // IDavyLamp.Tier: Warning = 0, Armed = 1
      level: c.level,
      useEcrecover: c.name === 'Secp256k1',
      p: hex(c.p),
      n: hex(c.n),
      b: hex(c.b),
      gx: hex(c.gx),
      gy: hex(c.gy),
      counter: d.counter,
      qx: hex(d.x),
      qy: hex(d.y),
    }
  })
  const lampSalt = salt(deployer, 'lamp.v1')
  const mirrorSalt = salt(deployer, 'mirror.v1')
  const mirror = create3Address(deployer, mirrorSalt)
  const targets = net.targets.map((t) => {
    const relaySalt = salt(deployer, `relay${t.chainId}`)
    return { ...t, relaySalt, relay: create3Address(deployer, relaySalt), mirrorSalt, mirror }
  })
  return {
    network,
    deployer,
    createx: CREATEX,
    l1ChainId: net.l1ChainId,
    l1Explorer: net.l1Explorer,
    beacon: { round: Number(round), signature: `0x${encG1(sig)}`, compressed: `0x${compressed}`, randomness: beacon },
    lamp: { salt: lampSalt, address: create3Address(deployer, lampSalt) },
    rungs,
    targets,
  }
}

async function main() {
  const [network, ...rest] = process.argv.slice(2)
  const opt = (name: string) => {
    const i = rest.indexOf(name)
    return i >= 0 ? rest[i + 1] : undefined
  }
  const round = opt('--round')
  const deployer = opt('--deployer')
  if (!network || !round || !deployer || !isAddress(deployer)) {
    console.error('usage: deploy-config.ts <testnet|mainnet> --round <n> --deployer <address>')
    process.exit(2)
  }
  const dryRun = rest.includes('--dry-run')
  const cfg = await build(network, BigInt(round), getAddress(deployer))
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
  const manifest = join(root, 'contracts', 'deployments', `${network}${dryRun ? '.dry-run' : ''}.json`)
  writeFileSync(manifest, JSON.stringify(cfg, null, 2) + '\n')
  console.log(`wrote ${manifest}`)
  const keeper = {
    network,
    l1ChainId: cfg.l1ChainId,
    l1Explorer: cfg.l1Explorer,
    lamp: cfg.lamp.address,
    targets: cfg.targets.map((t) => ({
      name: t.name,
      chainId: t.chainId,
      kind: t.kind,
      inbox: t.inbox,
      messenger: t.messenger,
      relay: t.relay,
      mirror: t.mirror,
      rpcEnv: t.rpcEnv,
      explorer: t.explorer,
    })),
  }
  if (!dryRun) {
    writeFileSync(join(root, 'keeper', 'deployments', `${network}.json`), JSON.stringify(keeper, null, 2) + '\n')
  }
  console.log(`lamp   ${cfg.lamp.address} on chain ${cfg.l1ChainId}`)
  for (const t of cfg.targets) console.log(`relay  ${t.relay} to ${t.name}`)
  console.log(`mirror ${cfg.targets[0]?.mirror} on every L2`)
  console.log(`beacon round ${round}, randomness ${cfg.beacon.randomness}`)
}

if (import.meta.main) await main()
