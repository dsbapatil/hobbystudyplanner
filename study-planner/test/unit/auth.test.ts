import { describe, expect, it } from 'vitest'
import { hashPin, isValidPinFormat, verifyPin } from '../../server/utils/pin'
import { makeSessionToken, verifySessionToken } from '../../server/utils/session'

describe('pin format', () => {
  it('accepts exactly four digits', () => {
    expect(isValidPinFormat('0123')).toBe(true)
    for (const bad of ['123', '12345', 'abcd', '12 4', '', ' 1234', '1234\n', 1234, null, undefined]) {
      expect(isValidPinFormat(bad)).toBe(false)
    }
  })
})

describe('pin hashing', () => {
  it('verifies the right pin and rejects the wrong one', () => {
    const h = hashPin('4821')
    expect(h).toMatch(/^[0-9a-f]{32}:[0-9a-f]{64}$/)
    expect(verifyPin('4821', h)).toBe(true)
    expect(verifyPin('4822', h)).toBe(false)
  })
  it('salts: the same pin hashes differently each time', () => {
    expect(hashPin('1111')).not.toBe(hashPin('1111'))
  })
  it('rejects missing or malformed stored hashes', () => {
    for (const bad of [null, undefined, '', 'nocolon', 'zz:zz', 'ab:cd']) expect(verifyPin('1234', bad)).toBe(false)
  })
})

describe('session token', () => {
  const secret = 'test-secret'
  it('round-trips the profile id', () => {
    expect(verifySessionToken(makeSessionToken(7, secret), secret)).toBe(7)
  })
  it('rejects a tampered id, signature or secret', () => {
    const [id, sig] = makeSessionToken(7, secret).split('.')
    expect(verifySessionToken(`8.${sig}`, secret)).toBeNull()
    expect(verifySessionToken(`${id}.${'0'.repeat(64)}`, secret)).toBeNull()
    expect(verifySessionToken(makeSessionToken(7, secret), 'other')).toBeNull()
  })
  it('rejects garbage', () => {
    for (const bad of [undefined, null, '', '7', '7.', '.abc', 'x.y', '0.' + 'a'.repeat(64)]) {
      expect(verifySessionToken(bad as string | undefined, secret)).toBeNull()
    }
  })
})
