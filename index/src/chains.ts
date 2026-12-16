import { createPublicClient, defineChain, http, type Chain, type PublicClient } from 'viem'
import { arbitrum, base, mainnet } from 'viem/chains'

export const robinhood = defineChain({
  id: 4663,
  name: 'Robinhood Chain',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.mainnet.chain.robinhood.com'] } },
})

export type ChainKey = 'ethereum' | 'arbitrum' | 'base' | 'robinhood'

interface ChainConfig {
  chain: Chain
  env: string
  fallback: string
  /**
   * Widest eth_getLogs block range the fallback RPC accepts for a single-topic query, or undefined when
   * it serves no historical logs (public Ethereum and Base endpoints need an archive key). Override with
   * <ENV>_LOG_RANGE, for example ETH_RPC_URL_LOG_RANGE=10000000 for an archive endpoint.
   */
  logRange?: bigint
  /** Chain id on the Etherscan V2 API, where its free plan serves this chain. */
  etherscanChainId?: number
}

const CHAINS: Record<ChainKey, ChainConfig> = {
  ethereum: { chain: mainnet, env: 'ETH_RPC_URL', fallback: 'https://ethereum-rpc.publicnode.com', etherscanChainId: 1 },
  arbitrum: {
    chain: arbitrum,
    env: 'ARBITRUM_RPC_URL',
    fallback: 'https://arb1.arbitrum.io/rpc',
    logRange: 10_000_000n,
    etherscanChainId: 42161,
  },
  base: { chain: base, env: 'BASE_RPC_URL', fallback: 'https://mainnet.base.org' },
  robinhood: {
    chain: robinhood,
    env: 'ROBINHOOD_RPC_URL',
    fallback: 'https://rpc.mainnet.chain.robinhood.com',
    logRange: 10_000_000n,
  },
}

/** Log range usable on this chain, or undefined when historical logs are unavailable. */
export function logRange(key: ChainKey): bigint | undefined {
  const cfg = CHAINS[key]
  const override = process.env[`${cfg.env}_LOG_RANGE`]
  if (override) return BigInt(override)
  // A custom RPC URL may not share the fallback's limits.
  if (process.env[cfg.env]) return undefined
  return cfg.logRange
}

/** Etherscan V2 chain id when ETHERSCAN_API_KEY is set and the free plan covers the chain. */
export function etherscanChainId(key: ChainKey): number | undefined {
  return process.env.ETHERSCAN_API_KEY ? CHAINS[key].etherscanChainId : undefined
}

export const CHAIN_KEYS = Object.keys(CHAINS) as ChainKey[]

const clients = new Map<ChainKey, PublicClient>()

export function client(key: ChainKey): PublicClient {
  let c = clients.get(key)
  if (!c) {
    const cfg = CHAINS[key]
    const url = process.env[cfg.env] || cfg.fallback
    c = createPublicClient({ chain: cfg.chain, transport: http(url, { batch: true, retryCount: 3 }) }) as PublicClient
    clients.set(key, c)
  }
  return c
}
