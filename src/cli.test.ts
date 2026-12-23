import {describe, expect, test} from 'bun:test'
import {parsePositionals} from './cli'

describe('parsePositionals', () => {
  test('tells a token from a profile, in either order', () => {
    const both = {token: '123456', profile: 'nonprod'}
    expect(parsePositionals(['nonprod', '123456'])).toEqual(both)
    expect(parsePositionals(['123456', 'nonprod'])).toEqual(both)
    expect(parsePositionals(['123456'], 'nonprod')).toEqual(both)
  })

  test('reads 12 digits as an account ID', () => {
    expect(parsePositionals(['342327770208']).profile).toBe('342327770208')
  })

  test('rejects a mistyped token and duplicates', () => {
    expect(() => parsePositionals(['12345'])).toThrow('not an MFA token')
    expect(() => parsePositionals(['123456', '654321'])).toThrow('one MFA')
    expect(() => parsePositionals(['a'], 'b')).toThrow('one profile')
  })
})
