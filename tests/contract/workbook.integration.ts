import assert from 'node:assert/strict'
import test from 'node:test'
import { unzipSync, strFromU8, zipSync, strToU8 } from 'fflate'
import { workbook, sheetText } from '../../apps/web/src/shared/files/sheet.ts'
import { prepareVerification } from '../../apps/api/src/modules/verification/verification-plan.ts'
import { verifyAnswer } from '../../apps/api/src/modules/verification/verification-answer.ts'
import type { ResourceFile } from '@mira/contracts/files'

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
class FixtureDOM {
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
function extract(bytes: Uint8Array) {
  const old = globalThis.DOMParser
  try {
    globalThis.DOMParser = FixtureDOM as unknown as typeof DOMParser
    return sheetText(bytes)
  } finally {
    globalThis.DOMParser = old
  }
}
function inventory(n = 1000, negative = 253) {
  return [
    ['商品ID', '名称', '库存', '单位'],
    ...Array.from({ length: n }, (_, i) => [
      'ID' + String(i + 1).padStart(4, '0'),
      '样品',
      i + 1 === negative ? '-2' : '3',
      '盒',
    ]),
  ]
}
const csv = (rows: string[][]): ResourceFile => ({
  name: '清点.csv',
  text: rows.map((r) => r.join(',')).join('\n'),
})
const xlsx = (rows: string[][]): ResourceFile => ({ name: '清点.xlsx', text: extract(workbook(rows)) })
const answer = '逐行核对 1,000 条，只有第 253 条数据 ID0253 库存 -2 盒。'
const question = '请查遍全表，逐行检查库存，只报负库存的编号、行号和数量。'
const synthetic = inventory()
const query = (file: ResourceFile, q: string, a: string) => verifyAnswer(prepareVerification(q, [file]), a)!

test('问题 13 · 千行 CSV 与真实 XLSX 逐行扫描一致，唯一负数和精确编号都能命中', () => {
  for (const f of [csv(synthetic), xlsx(synthetic)]) {
    for (const q of [
      question,
      '所有商品中库存小于 0 的是哪一行？',
      '请在整张表里找出负库存，不要只看节选',
      '查遍全表，不能只看 ID0253 的库存',
    ]) {
      const plan = prepareVerification(q, [f])!
      assert.equal(plan.scope, 'all')
      const [t] = plan.tables
      assert.deepEqual([t.total, t.checked, t.failed, t.pending], [1000, 1000, 0, 0])
      assert.deepEqual(t.ranges, [{ from: 1, to: 1000, state: 'checked' }])
      assert.deepEqual(t.totals, [{ field: '库存', value: '2995', unit: '盒' }])
      assert.deepEqual(t.rows, [
        { row: 253, line: 254, values: { 编号: 'ID0253', 库存: '-2盒' }, issues: ['负库存'] },
      ])
      assert.match(plan.prompt, /第 253 条数据.*ID0253.*-2盒/)
      assert.doesNotMatch(plan.prompt, /ID0001|ID0252|ID0254|ID1000/)
      assert.equal(verifyAnswer(plan, answer)!.status, 'verified')
      for (const wrong of [
        '没有负库存，全部正常。',
        answer.replace('253 条', '352 条'),
        answer.replace('-2', '-3'),
        answer + '另有异常 ID0456。',
      ]) {
        const result = verifyAnswer(plan, wrong)!
        assert.equal(result.status, 'wrong')
        assert.ok(result.safeAnswer?.includes('ID0253'))
      }
    }
    const selected = query(f, '只查 ID0253 的库存', 'ID0253 的库存为 -2盒。')
    assert.equal(selected.scope, 'lookup')
    assert.equal(selected.status, 'verified')
    assert.deepEqual(selected.tables[0].ranges, [{ from: 253, to: 253, state: 'checked' }])
    assert.equal(selected.tables[0].total, 1000)
    assert.equal(selected.tables[0].checked, 1)
    assert.equal(selected.canContinue, false)
    assert.equal(query(f, '查询 ID02530 库存', '未查到匹配记录').status, 'verified')
    assert.equal(query(f, '查询 ID02530 库存', 'ID02530 库存是 -2 盒').status, 'wrong')
  }
})

test('Excel 保留原表行号，隐藏行的值不入库，只有未缓存公式的行标为失败', () => {
  const zip = unzipSync(workbook(inventory(3, 3)))
  const path = 'xl/worksheets/sheet1.xml'
  const xml = strFromU8(zip[path])
    .replace('<row r="2"', '<row hidden="1" r="2"')
    .replace('</sheetData>', '<row r="5"><c r="C5"><f>1+1</f></c></row></sheetData>')
  zip[path] = strToU8(xml)
  const text = extract(zipSync(zip))
  assert.doesNotMatch(text, /ID0001/)
  const plan = prepareVerification(question, [{ name: '工作簿.xlsx', text }])!
  assert.deepEqual(
    plan.tables[0].rows.map((r) => [r.row, r.line]),
    [[2, 4]],
  )
  assert.equal(plan.tables[0].failed, 1)
  assert.equal(plan.canContinue, false)
  assert.notEqual(verifyAnswer(plan, '全表正常')!.status, 'verified')
})
