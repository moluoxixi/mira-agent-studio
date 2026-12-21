import type { ResourceFile } from '@mira/contracts/files'

// Strip only entire output-format clauses, never isolated terms inside a subject.
// Keep the unmodified question for the model, egress policy and exact policy checks.
const formatClauses = [
  /^保留(?:原文(?:中)?的?|原始)?(?:数字和单位|数值和单位|单位|[一二两三四五六\d]位小数)$/,
  /^(?:只|仅)(?:需要?)?(?:回答|输出|返回|给出|显示)(?:数字|数值|结果|答案)$/,
  /^(?:(?:只|仅)(?:需要?)?)?(?:回答|输出|返回|给出|显示|保留)(?:具体|准确|原始)?(?:金额|价格|数量|数值|数字)(?:和|及|与|带上?|并保留)(?:计量|货币)?单位$/,
  /^(?:以|用)(?:表格|列表|纯文本|markdown|json)(?:格式|形式)?(?:回答|返回|输出)$/i,
  /^(?:不需要|不要|不用)(?:解释|建议|说明)$/,
]

export function searchSubject(question: string) {
  const clauses = question
    .split(/[。！？；，,;!?\n]+/u)
    .map((s) => s.trim())
    .filter(Boolean)
  if (clauses.length < 2) return question
  const subject = clauses.filter(
    (clause) => !formatClauses.some((format) => format.test(clause.replace(/^请/, ''))),
  )
  return subject.length && subject.length < clauses.length ? subject.join(' ') : question
}

export const words = (str: string) => {
  const out: string[] = []
  const pieces =
    str
      .normalize('NFKC')
      .toLowerCase()
      .match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu) || []
  for (const p of pieces) {
    if (!/^\p{Script=Han}/u.test(p)) out.push(p.slice(0, 64))
    else {
      const chars = Array.from(p)
      for (let i = 0; i < chars.length; i++) {
        if (i > 0) out.push(chars[i - 1] + chars[i])
        out.push(chars[i])
      }
    }
  }
  return out
}
export function splitText(content: string) {
  const result: string[] = []
  let at = 0
  while (at < content.length) {
    let end = Math.min(at + 600, content.length)
    if (end !== content.length) {
      const boundary = Math.max(content.lastIndexOf('\n', end - 1), content.lastIndexOf('。', end - 1))
      if (boundary > at + 320) end = boundary + 1
      if (/[\uD800-\uDBFF]/.test(content[end - 1])) end--
    }
    result.push(content.slice(at, end).trim())
    if (end === content.length) break
    at = end - 60
  }
  return result.filter(Boolean)
}
// Use only the attachment supplied for this turn. The temporary ranking never
// inserts personal files in the team's full-text index.
export function excerpt(file: ResourceFile, limit: number, question: string): ResourceFile {
  const body = file.text
  if (body.length <= limit) return file
  const name = file.name + '（节选）'
  const sample = () => {
    const size = Math.max(1, Math.floor((limit - 6) / 3))
    const start = Math.floor((body.length - size) / 2)
    return {
      name,
      text: [body.slice(0, size), body.slice(start, start + size), body.slice(-size)].join('\n…\n'),
    }
  }
  if (limit < 680) return sample()
  const query = new Set(
    words(searchSubject(question))
      .filter((w) => w.length > 1)
      .slice(0, 80),
  )
  if (!query.size) return sample()
  const table = /\.(xlsx|csv|tsv)$/i.test(file.name)
  const rows: string[] = []
  if (table) {
    let sheet = '',
      heading = ''
    for (const row of body.split('\n')) {
      if (!row.trim()) continue
      if (row.startsWith('【工作表 · ')) {
        sheet = row.trim() + '\n'
        heading = ''
        continue
      }
      if (!heading && row.length < Math.min(limit / 4, 180)) {
        heading = sheet + row
      }
      const label = heading && heading !== sheet + row ? heading : sheet.trim()
      if (row.length <= limit - 200) rows.push(label ? label + '\n' + row : row)
      else for (const part of splitText(row)) rows.push(label ? label + '\n' + part : part)
    }
  }
  const parts = table ? rows : splitText(body)
  if (!parts.length) return sample()
  const count = new Map<string, number>()
  const ranked = parts.map((part, i) => {
    const source = table ? part.slice(part.lastIndexOf('\n') + 1) : part
    const matches = [...new Set(words(source).filter((t) => query.has(t)))]
    for (const key of matches) count.set(key, (count.get(key) || 0) + 1)
    return { part, i, matches, score: 0 }
  })
  for (const row of ranked) {
    row.score = row.matches.reduce((sum, key) => {
      const frequency = count.get(key)!
      // An exact product code is a better anchor than a common two-character term.
      return frequency === parts.length
        ? sum
        : sum + Math.log(1 + parts.length / frequency) * (/\d/.test(key) ? 3 : 1)
    }, 0)
  }
  ranked.sort((a, b) => b.score - a.score || a.i - b.i)
  if (!ranked[0].score) return sample()
  const chosen: typeof ranked = []
  let left = limit
  for (const row of ranked) {
    const length = row.part.length + (chosen.length ? 3 : 0)
    if (row.score < ranked[0].score * 0.35 || left < 1) break
    if (length <= left) {
      chosen.push(row)
      left -= length
    }
  }
  if (!chosen.length) return sample()
  chosen.sort((a, b) => a.i - b.i)
  return { name, text: chosen.map((o) => o.part).join('\n…\n') }
}
// Compare only visible FTS candidates. A single shared Chinese bigram like
// “复核” adds noise to a specific match. Keep short queries, product codes,
// and candidates that contribute a distinct term to a multi-topic question.
export function relevantPassages<T extends { terms?: unknown }>(rows: T[], terms: string[]) {
  if (terms.length < 3 || rows.length < 2) return rows
  const coverage = rows.map((row) => {
    const tokens = new Set(String(row.terms).split(' '))
    return terms.filter((t) => tokens.has(t))
  })
  const supported = new Set(coverage.filter((hits) => hits.length >= 3).flat())
  return rows.filter((_, i) => {
    const hits = coverage[i]
    return hits.length !== 1 || !/^\p{Script=Han}{2}$/u.test(hits[0]) || !supported.has(hits[0])
  })
}
