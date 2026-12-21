import { afterEach, describe, expect, test } from 'bun:test'
import type { Address } from 'viem'
import { TARGETS } from './targets'
import { usd, valueAtRisk } from './value'

const A = '0x1111111111111111111111111111111111111111' as Address
const realFetch = globalThis.fetch

function serve(body: unknown, status = 200) {
  globalThis.fetch = (async (input: string | URL | Request) => {
    serve.url = String(input)
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}
serve.url = ''

afterEach(() => {
  globalThis.fetch = realFetch
})

describe('value at risk', () => {
  test('formats dollars for reports', () => {
    expect(usd(null)).toBe('none')
    expect(usd(12_800_000_000)).toBe('$12.80B')
    expect(usd(310_200_000)).toBe('$310.2M')
    expect(usd(4_500)).toBe('$4,500')
  })

  test('roles that cannot move funds carry a reason, not a number', async () => {
    const v = await valueAtRisk('ethereum', A, { kind: 'none', reason: 'immutable core' })
    expect(v.usd).toBeNull()
    expect(v.source).toBe('immutable core')
  })

  test('DefiLlama TVL is read for the right chain, with its note and source', async () => {
    serve({ currentChainTvls: { Ethereum: 10_640_000_000, Base: 380_000_000, 'Ethereum-borrowed': 5 } })
    const v = await valueAtRisk('ethereum', A, { kind: 'defillama', slug: 'aave-v3', chain: 'Ethereum', note: 'n' })
    expect(serve.url).toBe('https://api.llama.fi/protocol/aave-v3')
    expect(v.usd).toBe(10_640_000_000)
    expect(v.note).toBe('n')
    expect(v.source).toContain('currentChainTvls.Ethereum')
  })

  test('a missing chain or a failed request is an error, never zero', async () => {
    serve({ currentChainTvls: { Base: 1 } })
    await expect(
      valueAtRisk('ethereum', A, { kind: 'defillama', slug: 'x', chain: 'Ethereum', note: '' }),
    ).rejects.toThrow('no Ethereum TVL')
    serve({ message: 'nope' }, 404)
    await expect(valueAtRisk('ethereum', A, { kind: 'ethbeat', project: 'nope' })).rejects.toThrow('HTTP 404')
  })

  test('ethbeat TVS takes the latest point and says how much sits in the bridge', async () => {
    serve([
      { timestamp: 1_795_000_000, totalTvs: 1, bySource: { canonical: 1 } },
      { timestamp: 1_795_111_200, totalTvs: 12_800_000_000, bySource: { canonical: 2_070_000_000 } },
    ])
    const v = await valueAtRisk('ethereum', A, { kind: 'ethbeat', project: 'base' })
    expect(serve.url).toBe('https://api.ethbeat.org/v1/tvs/base?range=7d')
    expect(v.usd).toBe(12_800_000_000)
    expect(v.asOf).toBe(new Date(1_795_111_200_000).toISOString())
    expect(v.note).toContain('$2.07B')
  })

  test('every target has a basis that fits what its roles control', () => {
    for (const t of TARGETS) {
      const k = t.value.kind
      if (t.category === 'chain') expect(k).toBe('ethbeat')
      if (t.category === 'stablecoin' || t.category === 'wrapped-btc') expect(k).toBe('supply')
      if (t.category === 'wrapped-btc' && t.value.kind === 'supply') expect(t.value.price).toBe('btc')
      if (t.category === 'stablecoin' && t.value.kind === 'supply') expect(t.value.price).toBe('face')
      // A basis of none needs at least one reason, and no role that can upgrade or mint.
      if (k === 'none') expect(t.roles.some((r) => r.power === 'upgrade' || r.power === 'mint')).toBe(false)
    }
  })
})
