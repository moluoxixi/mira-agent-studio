function csvText(rows: unknown[][]) {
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

export function download(name: string, value: string | Blob, type = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(value instanceof Blob ? value : new Blob([value], { type }))
  const a = document.createElement('a')
  a.download = name.replace(/[\/\\?%*:|"<>]/g, '_')
  a.href = url
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
export function csv(name: string, rows: unknown[][]) {
  download(name + '.csv', csvText(rows), 'text/csv;charset=utf-8')
}
