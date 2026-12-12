import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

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
    if (!path || !/^worksheets\/sheet\d+\.xml$/.test(path)) continue
    const content = xml(files['xl/' + path])
    const rows: string[] = []
    const hidden = new Set<number>()
    for (const col of nodes(content, 'col')) {
      if (!/^(true|1)$/.test(col.getAttribute('hidden') || '')) continue
      const first = Math.max(1, Number(col.getAttribute('min')))
      const last = Math.min(16384, Number(col.getAttribute('max')))
      for (let i = first; i <= last; i++) hidden.add(i)
    }
    for (const row of nodes(content, 'row')) {
      if (/^(true|1)$/.test(row.getAttribute('hidden') || '')) continue
      const cells: string[] = []
      for (const cell of nodes(row, 'c')) {
        const label = cell.getAttribute('r')?.match(/^[A-Z]{1,3}/)?.[0]
        const col = label
          ? Array.from(label).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)
          : cells.length + 1
        if (hidden.has(col)) continue
        const value = readCell(cell, shared, dateStyle, date1904)
          .replace(/[\n\r\t]+/g, ' ')
          .trim()
        if (!value) continue
        if (col > 512) throw Error('工作表有效范围超过 512 列，请精简后导入')
        cells[col - 1] = value
      }
      if (cells.length) {
        const value = cells.join('\t')
        characters += value.length + 1
        if (characters > 100000) throw Error('工作簿超过 10 万字，请拆分后导入')
        rows.push(value)
      }
    }
    if (rows.length)
      parts.push('【工作表 · ' + (sheet.getAttribute('name') || '数据') + '】\n' + rows.join('\n'))
  }
  if (!parts.length) throw Error('未找到可读的 Excel 数据。请保留可见的单元格和公式计算结果。')
  return parts.join('\n\n')
}
const escapeXml = (value: string) =>
  value
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
function column(n: number): string {
  return n > 26
    ? column(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26))
    : String.fromCharCode(64 + n)
}
// Write text as literal inline strings, including values beginning with "=".
export function workbook(rows: string[][]) {
  if (!rows.length || rows.some((row) => row.length > 512 || row.some((cell) => cell.length > 32767)))
    throw Error('表格超出导出范围，请下载 Markdown 原文')
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const rel = 'http://schemas.openxmlformats.org/package/2006/relationships'
  const content = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
  const entry = (body: string) => strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + body)
  const widths: number[] = []
  const data = rows
    .map((row, i) => {
      let height = i ? 25 : 30
      const cells = row.map((cell, j) => {
        const width = Array.from(cell).reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0)
        height = Math.max(height, Math.min(400, 18 * Math.ceil(width / 55) + 8))
        widths[j] = Math.min(62, Math.max(14, widths[j] || 0, width + 5))
        return (
          '<c r="' +
          column(j + 1) +
          (i + 1) +
          '" t="inlineStr" s="' +
          (i ? 0 : 1) +
          '"><is><t xml:space="preserve">' +
          escapeXml(cell) +
          '</t></is></c>'
        )
      })
      return '<row r="' + (i + 1) + '" ht="' + height + '" customHeight="1">' + cells.join('') + '</row>'
    })
    .join('')
  const cols = widths
    .map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>')
    .join('')
  const files = {
    '[Content_Types].xml': entry(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' +
        content +
        'sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="' +
        content +
        'worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="' +
        content +
        'styles+xml"/></Types>',
    ),
    '_rels/.rels': entry(
      '<Relationships xmlns="' +
        rel +
        '"><Relationship Id="rId1" Type="' +
        r +
        '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
    'xl/workbook.xml': entry(
      '<workbook xmlns="' +
        main +
        '" xmlns:r="' +
        r +
        '"><sheets><sheet name="结果" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': entry(
      '<Relationships xmlns="' +
        rel +
        '"><Relationship Id="rId1" Type="' +
        r +
        '/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="' +
        r +
        '/styles" Target="styles.xml"/></Relationships>',
    ),
    'xl/styles.xml': entry(
      '<styleSheet xmlns="' +
        main +
        '"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF5945BC"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    ),
    'xl/worksheets/sheet1.xml': entry(
      '<worksheet xmlns="' +
        main +
        '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' +
        cols +
        '</cols><sheetData>' +
        data +
        '</sheetData></worksheet>',
    ),
  }
  return new Uint8Array(zipSync(files))
}
