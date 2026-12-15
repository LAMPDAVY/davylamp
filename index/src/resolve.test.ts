import { describe, expect, test } from 'bun:test'
import { keccak256, toBytes } from 'viem'
import { unalias } from './resolve'
import { DEFAULT_ADMIN_ROLE, labelOf } from './roles'

describe('unalias', () => {
  test('reverses the L1-to-L2 alias seen on Robinhood Chain', () => {
    // Robinhood Chain UpgradeExecutor executor on L2, and the L1 contract behind it.
    expect(unalias('0x663703B4bC1F5e896Af2854548d6380F45F1C5D0')).toBe('0x552603b4bc1f5E896AF2854548D6380f45f1B4bf')
  })
  test('reverses the Base L2 ProxyAdmin owner to the L1 Safe', () => {
    expect(unalias('0x8cC51c3008b3f03Fe483B28B8Db90e19cF076a6d')).toBe('0x7bB41C3008B3f03FE483B28b8DB90e19Cf07595c')
  })
  test('wraps below zero modulo 2^160', () => {
    expect(unalias('0x0000000000000000000000000000000000000000').toLowerCase()).toBe('0xeeeeffffffffffffffffffffffffffffffffeeef')
  })
})

describe('labelOf', () => {
  test('names known role hashes', () => {
    expect(labelOf(DEFAULT_ADMIN_ROLE)).toBe('DEFAULT_ADMIN_ROLE')
    expect(labelOf(keccak256(toBytes('EXECUTOR_ROLE')))).toBe('EXECUTOR_ROLE')
  })
  test('returns unknown hashes raw', () => {
    const h = keccak256(toBytes('SOMETHING_ELSE'))
    expect(labelOf(h)).toBe(h)
  })
})
