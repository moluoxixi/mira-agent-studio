import type { ApiField } from '@mira/contracts/authoring'

// A response example can identify possible omissions. It cannot determine
// the team's output allowlist, whether a field is required, or its meaning.
function responseObject(text: string) {
  const markers = [
    ...text.matchAll(/(?:请求|入参|请求体|响应|出参|返回|request\b|response\b|HTTP\s*2\d\d\b)/gi),
  ]
  const last = markers.at(-1)
  if (!last || /请求|入参|request/i.test(last[0])) return
  const rest = text.slice(last.index + last[0].length)
  const start = rest.indexOf('{')
  if (start < 0 || start > 400 || rest.slice(0, start).includes('[')) return
  try {
    const body: unknown = JSON.parse(rest.slice(start, rest.lastIndexOf('}') + 1))
    return body && typeof body === 'object' && !Array.isArray(body) ? body : undefined
  } catch {
    // Ambiguous, incomplete or multiple examples require manual review.
    return
  }
}
function fieldList(fields: string[]) {
  const shown = fields
    .slice(0, 4)
    .map((k) => (k.length > 30 ? k.slice(0, 29) + '…' : k))
    .join('、')
  return fields.length > 4 ? shown + ' 等 ' + fields.length + ' 项' : shown
}
export function checkResponseExample(text: string, outputs: ApiField[]) {
  const body = responseObject(text)
  if (!body) return []
  const fields = new Map<string, string>()
  function collect(value: object, depth: number, prefix = '') {
    for (const [key, v] of Object.entries(value)) {
      if (!/^[A-Za-z_][\w-]{0,63}$/.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key))
        continue
      const path = prefix + key
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        if (depth < 4) collect(v, depth + 1, path + '.')
      } else if (['string', 'number', 'boolean'].includes(typeof v)) {
        fields.set(path, Number.isInteger(v) ? 'integer' : typeof v)
      }
    }
  }
  collect(body, 0)
  if (!fields.size) return []
  const notes: string[] = []
  const selected = new Set(outputs.map((f) => f.field))
  const missing = [...fields.keys()].filter((k) => !selected.has(k))
  if (missing.length)
    notes.push(
      '返回示例中还有未选字段 ' + fieldList(missing) + '。请只添加允许交给 Agent 的字段，其余可保留未选。',
    )
  const conflicts = outputs
    .filter((f) => {
      const actual = fields.get(f.field)
      return actual && actual !== f.type && !(actual === 'integer' && f.type === 'number')
    })
    .map((f) => f.field)
  if (conflicts.length) notes.push('返回示例与所选类型不一致，请核对 ' + fieldList(conflicts))
  return notes
}
