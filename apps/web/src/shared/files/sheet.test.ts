import assert from 'node:assert/strict'
import test from 'node:test'
import { unzipSync, strFromU8 } from 'fflate'
import { workbook } from './sheet.ts'

test('XLSX 导出只写文字，保留非 ASCII、前置零与公式样式的普通文本', () => {
  const buffer = workbook([
    ['名称', '编号', '输入'],
    ['雨衣 & 箱子', '0012', '=A1+4'],
    ['明天', '<条码>', '+2'],
  ])
  const zip = unzipSync(buffer)
  assert.ok(zip['xl/styles.xml'])
  const sheet = strFromU8(zip['xl/worksheets/sheet1.xml'])
  assert.match(sheet, /雨衣 &amp; 箱子/)
  assert.match(sheet, /0012/)
  assert.match(sheet, /=A1\+4/)
  assert.match(sheet, /&lt;条码&gt;/)
  assert.doesNotMatch(sheet, /<f[ >]/)
  assert.throws(() => workbook([['1'.repeat(32768)]]))
})
