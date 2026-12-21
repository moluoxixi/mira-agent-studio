export type DelimitedRow = { line: number; cells: string[]; malformed?: boolean }

// Preserve record ordinals separately from physical lines (quoted CSV can span lines).
export function delimitedRows(body: string, separator: string) {
  const rows: DelimitedRow[] = []
  let cells: string[] = [],
    cell = '',
    line = 1,
    start = 1
  let quoted = false,
    closed = false,
    malformed = false
  for (let i = 0; i <= body.length; i++) {
    const c = body[i] ?? '\n'
    if (quoted && i < body.length) {
      if (c === '"') {
        if (body[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          quoted = false
          closed = true
        }
      } else {
        cell += c
        if (c === '\n') line++
      }
    } else if (c === separator || c === '\n') {
      cells.push(cell.trim())
      cell = ''
      closed = false
      if (c === '\n') {
        if (cells.length > 1 || cells[0] || malformed || quoted)
          rows.push({ cells, line: start, malformed: malformed || quoted })
        start = ++line
        cells = []
        malformed = false
      }
    } else if (c === '"' && !cell.trim() && !closed) {
      quoted = true
    } else {
      if ((closed && c.trim()) || c === '"') malformed = true
      cell += c
    }
  }
  return rows
}
