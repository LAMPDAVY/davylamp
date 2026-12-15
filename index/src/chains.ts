import { createPublicClient, defineChain, http, type Chain, type PublicClient } from 'viem'
import { arbitrum, base, mainnet } from 'viem/chains'

export const robinhood = defineChain({
  id: 4663,
  name: 'Robinhood Chain',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.mainnet.chain.robinhood.com'] } },
})

export type ChainKey = 'ethereum' | 'arbitrum' | 'base' | 'robinhood'

const CHAINS: Record<ChainKey, { chain: Chain; env: string; fallback: string }> = {
  ethereum: { chain: mainnet, env: 'ETH_RPC_URL', fallback: 'https://ethereum-rpc.publicnode.com' },
  arbitrum: { chain: arbitrum, env: 'ARBITRUM_RPC_URL', fallback: 'https://arb1.arbitrum.io/rpc' },
  base: { chain: base, env: 'BASE_RPC_URL', fallback: 'https://mainnet.base.org' },
  robinhood: { chain: robinhood, env: 'ROBINHOOD_RPC_URL', fallback: 'https://rpc.mainnet.chain.robinhood.com' },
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
