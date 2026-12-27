/** Deterministic, in-process subword model. Only reviewed vocabulary may add a concept. */
export type CatalogTerm = { term: string; definition: string; ambiguous: boolean }
export type CatalogText = {
  text: string
  words: string[]
  phrases: string[]
  concepts: string[]
  vector: number[]
}

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().trim()
function words(text: string) {
  const tokens = new Set<string>()
  for (const [run] of text.matchAll(/[\p{Script=Han}]+|[\p{L}\p{N}]+/gu)) {
    const chars = Array.from(run)
    if (chars.length < 2 || !/^\p{Script=Han}/u.test(run)) tokens.add(run)
    else for (let i = 1; i < chars.length; i++) tokens.add(chars[i - 1] + chars[i])
  }
  return [...tokens]
}

export function catalogText(value: string, terms: readonly CatalogTerm[], dimensions = 512): CatalogText {
  const text = normalize(value)
  const direct = words(text)
  const concepts = new Set(direct)
  for (const term of terms) {
    if (term.ambiguous) continue
    const alias = normalize(term.term)
    const definition = normalize(term.definition)
    if (text.includes(alias) || text.includes(definition))
      for (const token of [...words(alias), ...words(definition)]) concepts.add(token)
  }
  const features = new Set<number>()
  for (const word of concepts) {
    let bucket = 17
    for (const c of word) bucket = (bucket * 131 + c.codePointAt(0)!) % dimensions
    features.add(bucket)
  }
  const phrases = text.split(/[\s。·、,;:!?]+/u).filter((part) => part.length >= 2)
  return {
    text,
    words: direct,
    phrases,
    concepts: [...concepts],
    vector: [...features].sort((a, b) => a - b),
  }
}

export function catalogScores(
  query: CatalogText,
  title: CatalogText,
  id: string,
  vector: readonly number[] | null,
) {
  const exact = query.text === normalize(id)
  const shared = query.words.filter((word) => title.words.includes(word)).length
  const keyword = exact
    ? 30000
    : query.text === title.text
      ? 20000
      : (title.text.includes(query.text) ? 10000 : 0) +
        Math.floor((5000 * shared) / Math.max(1, query.words.length))
  // A hash collision alone cannot recall a capability.
  const matched = vector?.length && query.concepts.some((word) => title.concepts.includes(word))
  const common = matched ? query.vector.filter((bucket) => vector.includes(bucket)).length : 0
  const semantic = common ? Math.round((8000 * common) / Math.sqrt(query.vector.length * vector!.length)) : 0
  return { keyword, semantic, combined: keyword + semantic }
}
