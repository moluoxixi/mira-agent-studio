import assert from 'node:assert/strict'
import test from 'node:test'
import { unzipSync, strFromU8, zipSync, strToU8 } from 'fflate'
import { workbook } from '../../apps/web/src/utils/files/sheet.ts'
import { extract } from '../helpers/workbook.ts'
import { VerificationTable } from '../../apps/api-hono/src/modules/governance/table.ts'

function inventory(n = 1000) {
  return [
    ['商品编号', '数量', '单位'],
    ...Array.from({ length: n }, (_, i) => ['ID' + String(i + 1).padStart(4, '0'), '3', '盒']),
  ]
}

test('千行 CSV 与 XLSX 核验同一份回答，精确定位第 253 条，编号前缀不能替代原编号', () => {
  const rows = inventory()
  const csv = rows.map((row) => row.join(',')).join('\n')
  const answer = csv.replace('ID0253,3', 'ID0253,2')
  for (const [name, source] of [
    ['Sheet1', csv],
    ['结果', extract(workbook(rows))],
  ]) {
    const table = VerificationTable.open(source, answer, name)
    assert.equal(table.size, 1000)
    for (let i = 1; i <= table.size; i++)
      assert.equal(table.check(i).state, i === 253 ? 'deviation' : 'confirmed')
    assert.equal(table.check(253).sourceRow, 254)
    assert.deepEqual(table.correction(253), { id: 'ID0253', quantity: '3', unit: '盒' })
    const missing = VerificationTable.open(source, answer.replace('ID0253,', 'ID02530,'), name)
    assert.equal(missing.check(253).state, 'indeterminate')
    assert.equal(missing.extraAnswerRows, 1)
  }
})

test('Excel 保留原表行号，隐藏行的值不入库，未缓存公式不能静默消失', () => {
  const zip = unzipSync(workbook(inventory(3)))
  const path = 'xl/worksheets/sheet1.xml'
  const xml = strFromU8(zip[path])
    .replace('<row r="2"', '<row hidden="1" r="2"')
    .replace('</sheetData>', '<row r="5"><c r="C5"><f>1+1</f></c></row></sheetData>')
  zip[path] = strToU8(xml)
  const text = extract(zipSync(zip))
  assert.doesNotMatch(text, /ID0001/)
  assert.match(text, /ID0003.*\n【缺少公式计算结果】$/)
  assert.throws(() => VerificationTable.open(text, text, '结果'))
})
