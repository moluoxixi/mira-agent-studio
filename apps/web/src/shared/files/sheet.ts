import { strFromU8, unzipSync } from 'fflate'

function xml(bytes: Uint8Array | undefined) {
  if (!bytes) throw Error('Excel 工作簿缺少必要文件，请重新另存为 XLSX')
  const source = strFromU8(bytes)
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw Error('不支持含外部实体的文件')
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length) throw Error('无法解析工作表内容')
  return doc
}
const nodes = (el: Document | Element, key: string) => Array.from(el.getElementsByTagNameNS('*', key))
const strings = (cell: Element) =>
  nodes(cell, 't')
    .map((t) => t.textContent || '')
    .join('')
function readCell(c: Element, shared: string[], dates: Set<number>, date1904: boolean) {
  const type = c.getAttribute('t')
  if (type === 'inlineStr') return strings(c)
  const value = nodes(c, 'v')[0]?.textContent || ''
  if (!value) return ''
  if (type === 's') return shared[Number(value)] || ''
  if (type === 'b') return value === '1' ? '是' : '否'
  if ((!type || type === 'n') && dates.has(Number(c.getAttribute('s')))) {
    const n = Number(value)
    if (n >= 0 && n < 2958466) {
      const d = new Date(
        Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : n < 60 ? 31 : 30) +
          Math.round(n * 86400000),
      )
      const clock = d.toISOString().slice(11, 19)
      return n < 1 ? clock : d.toISOString().slice(0, 10) + (clock === '00:00:00' ? '' : ' ' + clock)
    }
  }
  return value
}
// Local read-only preview. Read plain values, including cached results of formulas;
// never evaluate formulas, follow links or fetch external workbook parts.
export function sheetText(bytes: Uint8Array) {
  let remaining = 24_000_000
  const files = unzipSync(bytes, {
    filter: (f) => {
      if (
        !/^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(
          f.name,
        )
      )
        return false
      remaining -= f.originalSize
      if (remaining < 0) throw Error('解压后的表格超过 24 MB，请拆分后导入')
      return true
    },
  })
  const book = xml(files['xl/workbook.xml'])
  const date1904 = /^(1|true)$/.test(nodes(book, 'workbookPr')[0]?.getAttribute('date1904') || '')
  const paths = new Map(
    nodes(xml(files['xl/_rels/workbook.xml.rels']), 'Relationship')
      .filter((e) => !e.getAttribute('TargetMode'))
      .map((e) => [e.getAttribute('Id'), e.getAttribute('Target')?.replace(/^\/?xl\//, '')]),
  )
  const shared = files['xl/sharedStrings.xml']
    ? nodes(xml(files['xl/sharedStrings.xml']), 'si').map(strings)
    : []
  const dateStyle = new Set<number>()
  if (files['xl/styles.xml']) {
    const styles = xml(files['xl/styles.xml'])
    const formats = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57])
    for (const fmt of nodes(styles, 'numFmt')) {
      const code = (fmt.getAttribute('formatCode') || '').replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '')
      if (/yy|mm[/:]|dd|hh|ss/i.test(code)) formats.add(Number(fmt.getAttribute('numFmtId')))
    }
    const all = nodes(styles, 'cellXfs')[0]
    if (all)
      nodes(all, 'xf').forEach((style, i) => {
        if (formats.has(Number(style.getAttribute('numFmtId')))) dateStyle.add(i)
      })
  }
  const parts: string[] = []
  let characters = 0
  for (const sheet of nodes(book, 'sheet')) {
    if (['hidden', 'veryHidden'].includes(sheet.getAttribute('state') || '')) continue
    const id =
      sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ||
      sheet.getAttribute('r:id')
    const path = paths.get(id)
    if (path && /^chartsheets\//.test(path)) continue
    if (!path || !/^worksheets\/sheet\d+\.xml$/.test(path))
      throw Error('无法完整读取可见工作表，请将数据另存为普通 XLSX')
    const content = xml(files['xl/' + path])
    const rows: string[] = []
    const hidden = new Set<number>()
    for (const col of nodes(content, 'col')) {
      if (!/^(true|1)$/.test(col.getAttribute('hidden') || '')) continue
      const first = Math.max(1, Number(col.getAttribute('min')))
      const last = Math.min(16384, Number(col.getAttribute('max')))
      for (let i = first; i <= last; i++) hidden.add(i)
    }
    let previous = 0
    let sequence = 0
    for (const row of nodes(content, 'row')) {
      const rowNumber = Number(row.getAttribute('r') || sequence + 1)
      if (!Number.isSafeInteger(rowNumber) || rowNumber <= sequence || rowNumber > 1048576)
        throw Error('工作表行号无效或重复，请重新另存为 XLSX')
      sequence = rowNumber
      if (/^(true|1)$/.test(row.getAttribute('hidden') || '')) continue
      const cells: string[] = []
      let missingFormula = false
      for (const cell of nodes(row, 'c')) {
        const label = cell.getAttribute('r')?.match(/^[A-Z]{1,3}/)?.[0]
        const col = label
          ? Array.from(label).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)
          : cells.length + 1
        if (hidden.has(col)) continue
        const value = readCell(cell, shared, dateStyle, date1904)
          .replace(/[\n\r\t]+/g, ' ')
          .trim()
        if (!value) {
          if (nodes(cell, 'f').length) missingFormula = true
          continue
        }
        if (col > 512) throw Error('工作表有效范围超过 512 列，请精简后导入')
        cells[col - 1] = value
      }
      // An uncached formula on an otherwise empty row must not disappear
      // from a completeness check. Preserve source coordinates across gaps
      // without importing any hidden cell values.
      if (cells.length || missingFormula) {
        const value = cells.length ? cells.join('\t') : '【缺少公式计算结果】'
        characters += value.length + rowNumber - previous
        if (characters > 100000) throw Error('工作簿超过 10 万字，请拆分后导入')
        rows.push('\n'.repeat(rowNumber - previous - 1) + value)
        previous = rowNumber
      }
    }
    if (rows.length)
      parts.push('【工作表 · ' + (sheet.getAttribute('name') || '数据') + '】\n' + rows.join('\n'))
  }
  if (!parts.length) throw Error('未找到可读的 Excel 数据。请保留可见的单元格和公式计算结果。')
  return parts.join('\n\n')
}
export { workbook } from '@mira/domain/workbook'
