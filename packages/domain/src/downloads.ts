export function csvText(rows: unknown[][]) {
  const content = rows
    .map((row) =>
      row
        .map((x) => {
          let s = String(x ?? '')
          if (/^\s*[=+\-@\t\r]/.test(s)) s = "'" + s
          return '"' + s.replace(/"/g, '""') + '"'
        })
        .join(','),
    )
    .join('\r\n')
  return '\ufeff' + content
}
export function tableData(text: string) {
  const result: string[][] = []
  let inside = false
  for (const line of text.split('\n')) {
    if (!line.includes('|')) {
      if (inside) break
      continue
    }
    const row = line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((s) => s.trim())
    if (row.every((v) => /^:?-+:?$/.test(v))) continue
    if (row.length > 1) {
      inside = true
      result.push(row)
    }
  }
  return result.length >= 2 ? result : []
}
