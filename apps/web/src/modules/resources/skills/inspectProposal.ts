import type { SkillDocument } from '@mira/contracts/skills'
import { delimitedRows } from '@mira/domain/delimited'
import { csvText, tableData } from '@mira/domain/downloads'

/** Only for local model proposals. Existing files and user imports are not rewritten. */
export function proposalIssue({ name, text }: SkillDocument) {
  if (!text?.trim()) return '文件缺少正文，请补充或取消勾选'
  if (/\.(?:zip|pdf|xlsx?|docx?|pptx?|png|jpe?g|gif|webp)$/i.test(name))
    return '模型只能生成文本。请取消勾选，再上传真实文件'
  if (/\.(?:json|jsonl|ndjson)$/i.test(name)) {
    try {
      if (/\.json$/i.test(name)) JSON.parse(text)
      else for (const line of text.split('\n')) if (line.trim()) JSON.parse(line)
    } catch {
      return 'JSON 格式错误，请检查引号、括号和逗号'
    }
  }
  if (!/\.(?:csv|tsv)$/i.test(name)) return ''
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (/^\s*```/m.test(source)) return '请去掉代码围栏，只保留表格数据'
  if (/^\s*\|?\s*:?-{2,}:?\s*\|\s*:?-{2,}/m.test(source)) return '内容是 Markdown 表格，请转换为分隔文本'
  const tsv = /\.tsv$/i.test(name)
  const rows = delimitedRows(source, tsv ? '\t' : ',')
  for (const row of rows) {
    if (row.malformed) return '第 ' + row.line + ' 行的双引号没有正确配对'
    if (row.cells.length !== rows[0].cells.length) return '第 ' + row.line + ' 行列数与首行不一致'
    if (
      row.cells.length === 1 &&
      (tsv ? /,/.test(row.cells[0]) : /[\t，]/.test(row.cells[0])) &&
      !source.trimStart().startsWith('"')
    )
      return tsv ? 'TSV 应使用制表符分列' : 'CSV 应使用英文逗号分列'
  }
  return ''
}

// Offer an explicit conversion only for an unambiguous, complete pipe table.
export function suggestedCsv({ name, text }: SkillDocument) {
  if (!/\.csv$/i.test(name) || !text || text.includes('\\|')) return ''
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
  if (lines.length < 3 || lines.some((l) => !l.startsWith('|') || !l.endsWith('|'))) return ''
  const separator = lines[1].slice(1, -1).split('|')
  if (!separator.every((s) => /^\s*:?-{2,}:?\s*$/.test(s))) return ''
  const rows = tableData(lines.join('\n'))
  if (rows.length !== lines.length - 1 || !rows.every((row) => row.length === separator.length)) return ''
  return csvText(rows).slice(1)
}
