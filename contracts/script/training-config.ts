// Freezes the inputs of a training-ground deployment and predicts its address, before anything is sent.
//
//   bun script/training-config.ts <testnet|mainnet> --round <drand round> --deployer <address>
//
// Verifies the drand quicknet round, derives every training rung's target point for the network's Ethereum
// chain id from script/training-curves.json under the training domain tag, predicts the CreateX CREATE3
// address, and writes contracts/deployments/training.<network>.json, read by script/DeployTraining.s.sol.
// Anyone can recompute the file from the round, the deployer and the curves, and check every curve and point
// with `davy-verify derive-training`.
//
// Use a round published after the curves were fixed (they are, by rule, in gen-training-curves.ts); the
// deployer cannot choose the curves, so the round cannot be ground to make a rung easier.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bls12_381 } from '@noble/curves/bls12-381.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { getAddress, isAddress, type Address, type Hex } from 'viem'
import { CREATEX, NETWORKS, create3Address, fetchRound, salt } from './deploy-config'
import { encG1, G1, QUICKNET, roundMessage, sigs } from './drand-vectors'
import { deriveTraining, type TrainingCurve } from './gen-training-curves'

const here = dirname(fileURLToPath(import.meta.url))
const hex = (v: bigint) => `0x${v.toString(16).padStart(64, '0')}`

export function loadCurves(): TrainingCurve[] {
  type Raw = { name: string; bits: number; p: string; n: string; b: string; gx: string; gy: string }
  const raw = JSON.parse(readFileSync(join(here, 'training-curves.json'), 'utf8')) as Raw[]
  return raw.map((c) => ({
    name: c.name,
    bits: c.bits,
    p: BigInt(c.p),
    n: BigInt(c.n),
    b: BigInt(c.b),
    gx: BigInt(c.gx),
    gy: BigInt(c.gy),
  }))
}

export async function buildTraining(network: string, round: bigint, deployer: Address) {
  const net = NETWORKS[network]
  if (!net) throw new Error(`network must be one of ${Object.keys(NETWORKS).join(', ')}`)
  const compressed = await fetchRound(round)
  const sig = G1.fromHex(compressed)
  const pk = bls12_381.G2.Point.fromHex(QUICKNET.publicKey)
  if (!sigs.verify(sig, sigs.hash(roundMessage(round), QUICKNET.dst), pk)) {
    throw new Error(`drand round ${round}: signature does not verify against quicknet`)
  }
  const beacon = `0x${bytesToHex(sha256(hexToBytes(compressed)))}` as Hex
  const rungs = loadCurves().map((c, id) => {
    const d = deriveTraining(c, beacon, BigInt(net.l1ChainId), id)
    return {
      curve: c.name,
      bits: c.bits,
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
  const trainingSalt = salt(deployer, 'training.v1')
  return {
    network,
    deployer,
    createx: CREATEX,
    chainId: net.l1ChainId,
    explorer: net.l1Explorer,
    beacon: { round: Number(round), signature: `0x${encG1(sig)}`, compressed: `0x${compressed}`, randomness: beacon },
    training: { salt: trainingSalt, address: create3Address(deployer, trainingSalt) },
    rungs,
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
    console.error('usage: training-config.ts <testnet|mainnet> --round <n> --deployer <address>')
    process.exit(2)
  }
  const cfg = await buildTraining(network, BigInt(round), getAddress(deployer))
  const file = join(here, '..', 'deployments', `training.${network}.json`)
  writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n')
  console.log(`wrote ${file}`)
  console.log(`training ground ${cfg.training.address} on chain ${cfg.chainId}`)
  console.log(`beacon round ${round}, randomness ${cfg.beacon.randomness}`)
}

if (import.meta.main) await main()
