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
