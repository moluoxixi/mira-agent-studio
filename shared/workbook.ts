import { strToU8, zipSync } from 'fflate'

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
