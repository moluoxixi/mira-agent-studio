import { packageLinks } from '@mira/domain/skill-links'
import { delimitedRows } from '@mira/domain/delimited'

type Block =
  | { title: string; level: number }
  | { code: string }
  | { table: string[][] }
  | { parts: ReturnType<typeof packageLinks>; bullet: string }
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((s) => s.trim())

// Render a small textual subset. Never inject HTML, fetch images or run embedded content.
export function markdownBlocks(content: string, path: string) {
  const lines = content.replaceAll('\r', '').split('\n')
  if (lines.length > 1500) return
  const blocks: Block[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    const fence = line.match(/^(`{3,}|~{3,})/)?.[1]
    if (fence) {
      const code: string[] = []
      while (++i < lines.length && !lines[i].trim().startsWith(fence)) code.push(lines[i])
      blocks.push({ code: code.join('\n') })
      continue
    }
    if (line.startsWith('|') && /^\|\s*:?-{2,}/.test(lines[i + 1]?.trim() || '')) {
      const table = [cells(line)]
      ++i
      while (lines[i + 1]?.trim().startsWith('|')) table.push(cells(lines[++i]))
      if (table.length * table[0].length > 4096 || table.some((r) => r.length !== table[0].length)) return
      blocks.push({ table })
      continue
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) blocks.push({ title: heading[2], level: heading[1].length })
    else {
      const mark = line.match(/^(\d+[.、]|[-*+])\s+/)
      blocks.push({
        bullet: mark ? (mark[1].length === 1 ? '•' : mark[1]) : '',
        parts: packageLinks(line.slice(mark?.[0].length || 0), path),
      })
    }
  }
  return blocks
}

export function tablePreview(text: string, separator: string) {
  const rows = delimitedRows(text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'), separator)
  if (!rows.length || rows.some((r) => r.malformed || r.cells.length !== rows[0].cells.length)) return
  const limit = Math.min(200, Math.floor(4096 / rows[0].cells.length))
  if (limit < 2) return
  return { table: rows.slice(0, limit).map((r) => r.cells), total: rows.length }
}
