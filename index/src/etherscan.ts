import type { Address, Hex } from 'viem'

export interface RawLog {
  blockNumber: bigint
  topics: Hex[]
}

const API = 'https://api.etherscan.io/v2/api'
const PAGE = 1000

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Every log of `address` with `topic0`, from Etherscan's logs API. Etherscan returns at most 1,000 logs per
 * call, so the scan restarts from the last block seen until a page comes back short. Logs in that block
 * repeat; callers dedupe.
 */
export async function etherscanLogs(chainId: number, address: Address, topic0: Hex): Promise<RawLog[]> {
  const key = process.env.ETHERSCAN_API_KEY
  if (!key) throw new Error('ETHERSCAN_API_KEY is not set')
  const out: RawLog[] = []
  let fromBlock = 0n
  for (;;) {
    const url = new URL(API)
    url.search = new URLSearchParams({
      chainid: String(chainId),
      module: 'logs',
      action: 'getLogs',
      address,
      topic0,
      fromBlock: fromBlock.toString(),
      toBlock: 'latest',
      page: '1',
      offset: String(PAGE),
      apikey: key,
    }).toString()

    const body = await fetchWithRetry(url)
    // status "0" with "No records found" is an empty result, not an error.
    if (body.status !== '1') {
      if (Array.isArray(body.result) || /no records/i.test(body.message ?? '')) return out
      throw new Error(`etherscan: ${body.message}: ${String(body.result).slice(0, 120)}`)
    }
    const page = body.result as { blockNumber: Hex; topics: Hex[] }[]
    for (const l of page) out.push({ blockNumber: BigInt(l.blockNumber), topics: l.topics })
    if (page.length < PAGE) return out
    const last = BigInt(page[page.length - 1]!.blockNumber)
    if (last === fromBlock) throw new Error('etherscan: more than 1,000 logs in one block')
    fromBlock = last
  }
}

async function fetchWithRetry(url: URL): Promise<{ status: string; message?: string; result: unknown }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url)
    const body = (await res.json()) as { status: string; message?: string; result: unknown }
    // The free plan allows a few calls per second; back off on its rate-limit answer.
    if (body.status === '0' && /rate limit/i.test(String(body.result)) && attempt < 5) {
      await sleep(400 * (attempt + 1))
      continue
    }
    return body
  }
}
