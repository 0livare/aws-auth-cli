import type {ProfileInfo} from './credentials'

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

function isSubsequence(query: string, name: string): boolean {
  let i = 0
  for (const char of name) if (char === query[i]) i++
  return i === query.length
}

/** From strictest to loosest; both arguments are normalized */
const MATCHERS: ((name: string, query: string) => boolean)[] = [
  (name, query) => name === query,
  // Whole words, so "prod" picks "rep-prod" over "rep-nonprod"
  (name, query) => `-${name}-`.includes(`-${query}-`),
  (name, query) => name.includes(query),
  (name, query) => isSubsequence(query, name),
]

/**
 * Profiles whose name loosely matches the query. Only the matches from the
 * strictest matcher that finds any are returned, so a good match is never
 * made ambiguous by a weaker one.
 */
export function fuzzyFindProfiles(
  profiles: ProfileInfo[],
  query: string,
): ProfileInfo[] {
  const q = normalize(query)
  if (!q) return []
  for (const matches of MATCHERS) {
    const found = profiles.filter((p) => matches(normalize(p.name), q))
    if (found.length > 0) return found
  }
  return []
}
