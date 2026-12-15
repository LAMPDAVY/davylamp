import { describe, expect, test } from 'bun:test'
import { accountTypeFromCode, ZERO } from './classify'

const A = '0x1111111111111111111111111111111111111111'

describe('accountTypeFromCode', () => {
  test('zero address is renounced', () => {
    expect(accountTypeFromCode(ZERO, undefined)).toBe('renounced')
  })
  test('empty code is an EOA', () => {
    expect(accountTypeFromCode(A, '0x')).toBe('eoa')
    expect(accountTypeFromCode(A, undefined)).toBe('eoa')
  })
  test('EIP-7702 delegation designator is an EOA, not a contract', () => {
    expect(accountTypeFromCode(A, `0xef0100${'22'.repeat(20)}`)).toBe('eoa-7702')
  })
  test('0xef0100 prefix with the wrong length is a contract', () => {
    expect(accountTypeFromCode(A, `0xef0100${'22'.repeat(21)}`)).toBe('contract')
  })
  test('ordinary bytecode is a contract', () => {
    expect(accountTypeFromCode(A, '0x6080604052')).toBe('contract')
  })
})
