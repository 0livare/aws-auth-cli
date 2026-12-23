import {describe, expect, test} from 'bun:test'
import {fuzzyFindProfiles} from './match'

const profiles = ['rep-nonprod', 'rep-prod', 'Data_Lake', 'sandbox'].map(
  (name) => ({name}),
)
const find = (query: string) =>
  fuzzyFindProfiles(profiles, query).map((p) => p.name)

describe('fuzzyFindProfiles', () => {
  test.each([
    ['nonprod', ['rep-nonprod']],
    ['prod', ['rep-prod']],
    ['REP-PROD', ['rep-prod']],
    ['data-lake', ['Data_Lake']],
    ['sand', ['sandbox']],
    ['npd', ['rep-nonprod']],
    ['rep', ['rep-nonprod', 'rep-prod']],
    ['zzz', []],
    ['--', []],
  ])('%s', (query, expected) => {
    expect(find(query)).toEqual(expected)
  })
})
