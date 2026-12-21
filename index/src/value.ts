// Value at risk per target (methodology next step 4): what the target's most powerful role could take or
// create, in US dollars, with the source of every number. Written next to the scan output so the assessment
// can be re-run offline. Values overlap (USDC on Base is inside Base's TVS and inside lending TVLs), so they
// are never added up.
//
//   bun run scan value              every target
//   bun run scan value usdc-base    one target
//
// The basis depends on what the role can do, not on the size of the protocol:
//   supply      a token whose mint or upgrade role can create or take the whole supply: totalSupply at the
//               scan block, stablecoins at face value, BTC tokens at Chainlink's BTC / USD on Ethereum
//   comet-base  a Compound v3 market: the base asset supplied (totalSupply), at face value. Collateral is not
//               counted, so this is a lower bound
//   defillama   a protocol whose upgrade role can take deposits: its TVL on the chain, from DefiLlama
//   ethbeat     a rollup whose upgrade or chain-owner role controls everything the chain secures: its total
//               value secured (TVS), from ethbeat (formerly L2BEAT)
//   none        roles that cannot move user funds (an immutable core, a factory owner who only sets fees)
import { formatUnits, parseAbi, type Address } from 'viem'
import { client, type ChainKey } from './chains'

export type ValueBasis =
  | { kind: 'supply'; price: 'face' | 'btc' }
  | { kind: 'comet-base' }
  | { kind: 'defillama'; slug: string; chain: 'Ethereum' | 'Arbitrum' | 'Base'; note: string }
  | { kind: 'ethbeat'; project: string }
  | { kind: 'none'; reason: string }

export interface ValueAtRisk {
  /** US dollars, or null when the roles cannot move user funds. */
  usd: number | null
  basis: ValueBasis['kind']
  /** Where each number came from, precise enough to reproduce. */
  source: string
  /** When the number was read (ISO 8601) or the time of the data point it uses. */
  asOf: string
  /** Lower bound, or what the number leaves out. */
  note?: string
}

/** Chainlink BTC / USD on Ethereum, 8 decimals. */
export const BTC_USD_FEED: Address = '0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c'

const erc20 = parseAbi(['function totalSupply() view returns (uint256)', 'function decimals() view returns (uint8)'])
const feed = parseAbi([
  'function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)',
  'function decimals() view returns (uint8)',
])

/** Rounds a dollar figure for display: $1.23B, $456.7M. */
export function usd(v: number | null): string {
  if (v === null) return 'none'
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`
  return `$${Math.round(v).toLocaleString('en-US')}`
}

async function supply(chain: ChainKey, token: Address): Promise<{ amount: number; block: bigint; text: string }> {
  const c = client(chain)
  const block = await c.getBlockNumber()
  const [raw, decimals] = await Promise.all([
    c.readContract({ address: token, abi: erc20, functionName: 'totalSupply', blockNumber: block }),
    c.readContract({ address: token, abi: erc20, functionName: 'decimals', blockNumber: block }),
  ])
  const text = formatUnits(raw, decimals)
  return { amount: Number(text), block, text }
}

export async function btcUsd(): Promise<{ price: number; round: bigint; updatedAt: bigint }> {
  const c = client('ethereum')
  const [round, decimals] = await Promise.all([
    c.readContract({ address: BTC_USD_FEED, abi: feed, functionName: 'latestRoundData' }),
    c.readContract({ address: BTC_USD_FEED, abi: feed, functionName: 'decimals' }),
  ])
  const [roundId, answer, , updatedAt] = round
  if (answer <= 0n) throw new Error('BTC / USD feed answered a non-positive price')
  return { price: Number(formatUnits(answer, decimals)), round: roundId, updatedAt }
}

async function json(url: string): Promise<unknown> {
  const r = await fetch(url, { headers: { accept: 'application/json' } })
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`)
  return r.json()
}

export async function valueAtRisk(chain: ChainKey, address: Address, basis: ValueBasis): Promise<ValueAtRisk> {
  const now = new Date().toISOString()
  switch (basis.kind) {
    case 'none':
      return { usd: null, basis: 'none', source: basis.reason, asOf: now }
    case 'supply': {
      const s = await supply(chain, address)
      if (basis.price === 'face') {
        return {
          usd: s.amount,
          basis: 'supply',
          source: `totalSupply() ${s.text} on ${chain} at block ${s.block}, at face value ($1)`,
          asOf: now,
        }
      }
      const btc = await btcUsd()
      return {
        usd: s.amount * btc.price,
        basis: 'supply',
        source:
          `totalSupply() ${s.text} on ${chain} at block ${s.block}, times Chainlink BTC / USD ${btc.price} ` +
          `(${BTC_USD_FEED} on Ethereum, round ${btc.round})`,
        asOf: new Date(Number(btc.updatedAt) * 1000).toISOString(),
      }
    }
    case 'comet-base': {
      const s = await supply(chain, address)
      return {
        usd: s.amount,
        basis: 'comet-base',
        source: `totalSupply() ${s.text} (base asset supplied) on ${chain} at block ${s.block}, at face value ($1)`,
        asOf: now,
        note: 'lower bound: collateral posted by borrowers is not counted',
      }
    }
    case 'defillama': {
      const d = (await json(`https://api.llama.fi/protocol/${basis.slug}`)) as {
        currentChainTvls?: Record<string, number>
      }
      const tvl = d.currentChainTvls?.[basis.chain]
      if (typeof tvl !== 'number') throw new Error(`DefiLlama ${basis.slug}: no ${basis.chain} TVL`)
      return {
        usd: tvl,
        basis: 'defillama',
        source: `DefiLlama api.llama.fi/protocol/${basis.slug}, currentChainTvls.${basis.chain}`,
        asOf: now,
        note: basis.note,
      }
    }
    case 'ethbeat': {
      const points = (await json(`https://api.ethbeat.org/v1/tvs/${basis.project}?range=7d`)) as {
        timestamp: number
        totalTvs: number
        bySource?: { canonical?: number }
      }[]
      const last = points.at(-1)
      if (!last) throw new Error(`ethbeat ${basis.project}: no TVS data`)
      return {
        usd: last.totalTvs,
        basis: 'ethbeat',
        source: `ethbeat api.ethbeat.org/v1/tvs/${basis.project}, totalTvs of the latest point`,
        asOf: new Date(last.timestamp * 1000).toISOString(),
        note:
          last.bySource?.canonical !== undefined
            ? `everything the chain secures; ${usd(last.bySource.canonical)} of it is escrowed in its Ethereum bridge`
            : 'everything the chain secures',
      }
    }
  }
}
