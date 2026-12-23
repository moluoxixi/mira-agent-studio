// JSON.parse silently keeps the last value for a duplicate key. Detect it
// before using a credential, dataset ID or other scoped field. Keep grammar
// and string unescaping in the native parser, including escaped property names.
export function parseStrict(raw: string): unknown {
  if (raw.startsWith('\uFEFF')) raw = raw.slice(1)
  const containers: (Set<string> | null)[] = []
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i]
    if (char === '{' || char === '[') {
      if (containers.length >= 64) throw Error('JSON depth exceeded')
      containers.push(char === '{' ? new Set<string>() : null)
    } else if (char === '}' || char === ']') {
      containers.pop()
    } else if (char === '"') {
      const start = i
      // Quotes inside escaped strings, object-looking text and arrays of
      // values are unrelated to the current object's key set.
      while (++i < raw.length && raw[i] !== '"') {
        if (raw[i] === '\\') i++
      }
      const keys = containers.at(-1)
      if (!keys) continue
      let next = i + 1
      while (next < raw.length && /[ \t\r\n]/.test(raw[next])) next++
      if (raw[next] === ':') {
        const key = JSON.parse(raw.slice(start, i + 1)) as string
        if (keys.has(key)) throw Error('Duplicate JSON property')
        keys.add(key)
      }
    } else if (char === '-' || (char >= '0' && char <= '9')) {
      const start = i
      while (i + 1 < raw.length && /[0-9eE+.-]/.test(raw[i + 1])) i++
      if (i - start >= 100) throw Error('JSON number too long')
    }
  }
  return JSON.parse(raw)
}
