import { unzipSync, strFromU8, zipSync, strToU8 } from 'fflate'
import { workbook, sheetText } from '../../apps/web/src/utils/files/sheet.ts'

// Node has no browser DOM. This adapter implements only the DOM reads used on
// our own generated workbook fixtures. The archive, paths, cell extraction,
// bounds checks, strings and all downstream parsing are production code.
class FixtureElement {
  name: string
  attrs: string
  textContent = ''
  children: FixtureElement[] = []
  constructor(name: string, attrs = '') {
    this.name = name
    this.attrs = attrs
  }
  getAttribute(key: string) {
    return this.attrs.match(new RegExp('(?:^|\\s)' + key + '="([^"]*)"'))?.[1] ?? null
  }
  getAttributeNS(_: string, key: string) {
    return this.getAttribute('r:' + key)
  }
  getElementsByTagName(key: string): FixtureElement[] {
    return this.children.flatMap((c) => [...(c.name === key ? [c] : []), ...c.getElementsByTagName(key)])
  }
  getElementsByTagNameNS(_: string, key: string) {
    return this.getElementsByTagName(key)
  }
}
export class FixtureDOM {
  parseFromString(xml: string) {
    const root = new FixtureElement('document'),
      stack = [root]
    for (const m of xml.matchAll(/<([^>]+)>|([^<]+)/g)) {
      const top = stack.at(-1)!
      if (m[2])
        top.textContent += m[2].replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>')
      else if (m[1].startsWith('?')) continue
      else if (m[1].startsWith('/')) stack.pop()
      else {
        const child = new FixtureElement(m[1].split(/[\s/]/)[0], m[1])
        top.children.push(child)
        if (!m[1].endsWith('/')) stack.push(child)
      }
    }
    return root
  }
}
export function extract(bytes: Uint8Array) {
  const old = globalThis.DOMParser
  try {
    globalThis.DOMParser = FixtureDOM as unknown as typeof DOMParser
    return sheetText(bytes)
  } finally {
    globalThis.DOMParser = old
  }
}

export function twoSheetWorkbook() {
  const files = unzipSync(
    workbook([
      ['编号', '状态'],
      ['A', '完成'],
    ]),
  )
  const south = unzipSync(
    workbook([
      ['编号', '状态'],
      ['隐藏记录', '不应提取'],
      ['A', '待核'],
    ]),
  )
  const path = 'xl/worksheets/sheet1.xml'
  files['xl/worksheets/sheet2.xml'] = strToU8(
    strFromU8(south[path]).replace('<row r="2"', '<row hidden="1" r="2"'),
  )
  const modify = (part: string, update: (xml: string) => string) => {
    files[part] = strToU8(update(strFromU8(files[part])))
  }
  modify('xl/workbook.xml', (xml) =>
    xml
      .replace('name="结果"', 'name="北店"')
      .replace('</sheets>', '<sheet name="南店" sheetId="2" r:id="rId3"/></sheets>'),
  )
  modify('xl/_rels/workbook.xml.rels', (xml) =>
    xml.replace(
      '</Relationships>',
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    ),
  )
  modify('[Content_Types].xml', (xml) =>
    xml.replace(
      '</Types>',
      '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    ),
  )
  return zipSync(files)
}
