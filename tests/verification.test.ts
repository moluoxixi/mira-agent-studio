import assert from 'node:assert/strict'
import test from 'node:test'
import { unzipSync, strFromU8, zipSync, strToU8 } from 'fflate'
import { workbook, sheetText } from '../src/sheet.ts'
import { prepareVerification } from '../server/verification-plan.ts'
import { verifyAnswer } from '../server/verification-answer.ts'
import { verificationSummary } from '../shared/verification.ts'
import type { TaskStep } from '../shared/execution.ts'
import type { ResourceFile } from '../shared/web.ts'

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
const order = (text: string): ResourceFile => ({ name: '原始单据.json', text })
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

test('失败分批只补本批和剩余行，序号、库存、金额与退款均不重复汇总', () => {
  const rows = inventory(1000, 953)
  for (const [i, r] of rows.entries())
    r.push(...(i === 0 ? ['数量', '订单金额（元）', '退款金额'] : ['2', '0.30', '0.10']))
  const f = csv(rows),
    q = '逐行检查库存，汇总数量、订单金额、退款和异常项'
  const first = prepareVerification(q, [f], [], {
    dataAt: 123456,
    beforeBatch: ({ from }) => {
      if (from === 901) throw Error('不得写入摘要的错误正文')
    },
  })!
  const report = verifyAnswer(first, '所有行都正常，已核对全部数据。')!
  const t = report.tables[0]
  assert.deepEqual([t.total, t.checked, t.failed, t.pending], [1000, 900, 20, 80])
  assert.deepEqual(
    t.ranges.map((r) => [r.from, r.to, r.state]),
    [
      [1, 900, 'checked'],
      [901, 920, 'failed'],
      [921, 1000, 'pending'],
    ],
  )
  assert.equal(report.canContinue, true)
  assert.equal(report.canCorrect, false)
  assert.notEqual(report.status, 'verified')
  assert.doesNotMatch(JSON.stringify(report), /不得写入摘要的错误正文|所有行都正常/)
  assert.match(report.safeAnswer!, /成功检查 900 条，失败 20 条，未处理 80 条/)
  const froms: number[] = []
  const final = prepareVerification(q, [f], [], {
    previous: JSON.parse(JSON.stringify(report)),
    beforeBatch: (b) => {
      froms.push(b.from)
    },
  })!
  assert.deepEqual(froms, [901, 921, 941, 961, 981])
  assert.equal(final.dataAt, 123456)
  assert.equal(final.canContinue, false)
  assert.equal(final.complete, true)
  assert.equal(final.tables[0].checked, 1000)
  assert.deepEqual(
    final.tables[0].rows.map((r) => r.row),
    [953],
  )
  assert.deepEqual(
    final.tables[0].totals.map((m) => [m.field, m.value]),
    [
      ['库存', '2995'],
      ['数量', '2000'],
      ['金额', '300'],
      ['退款', '100'],
    ],
  )
  assert.deepEqual(final.tables, prepareVerification(q, [f], [], { dataAt: 123456 })!.tables)
  assert.equal(verifyAnswer(final, final.summary)!.status, 'verified')
  assert.throws(
    () => prepareVerification(q, [f], [], { previous: verifyAnswer(final, final.summary) }),
    /资料或核验进度/,
  )
  assert.throws(() => prepareVerification(q, [csv(synthetic)], [], { previous: report }), /资料或核验进度/)
})

test('CSV 转义逗号、引号、跨行字段和千分位精确核对，格式错误不进入合计', () => {
  const f = {
    name: '来源.csv',
    text: '\uFEFF订单号,名称,金额,退款\r\nO01,"展示,含""引号""\n换行","5,800.10",0.15\r\nO02,普通,0.10,0.20\r\nO03,缺值,,0\r\nO04,精度,1.123,0',
  }
  const p = prepareVerification('逐行检查，汇总全部金额及退款异常', [f])!
  const t = p.tables[0]
  assert.deepEqual([t.total, t.checked, t.failed, t.pending], [4, 2, 2, 0])
  assert.equal(t.rows[0].line, 4)
  assert.deepEqual(t.rows[0].issues, ['退款超过金额'])
  assert.deepEqual(
    t.totals.map((m) => m.value),
    ['5800.2', '0.35'],
  )
  assert.equal(p.canContinue, false)
  assert.equal(verifyAnswer(p, '已检查金额合计5800.2元。')!.status, 'unknown')
  const malformed = prepareVerification('全表核对库存', [
    { name: '表.csv', text: 'ID,库存\nA01,"2\nA02,-1' },
  ])!
  assert.equal(malformed.tables[0].failed, 1)
  assert.equal(malformed.canContinue, false)
  assert.equal(verifyAnswer(malformed, '没有异常')!.status, 'unknown')
})

test('多工作表和重复出现的商品各按来源行处理，单元缺失、重复表头及混合单位不作全表背书', () => {
  const f = {
    name: '分店.xlsx',
    text: '【工作表 · 甲】\n编号\t库存（盒）\nA01\t2\nA01\t-1\n\n【工作表 · 乙】\n编号\t库存（箱）\nA01\t3',
  }
  const plan = prepareVerification('全表检查库存', [f])!
  assert.deepEqual(
    plan.tables.map((t) => [t.checked, t.totals[0].value, t.totals[0].unit]),
    [
      [2, '1', '盒'],
      [1, '3', '箱'],
    ],
  )
  assert.notEqual(verifyAnswer(plan, '全部正常')!.status, 'verified')
  const malformed = query({ name: '错误.csv', text: 'ID,库存,库存\nX,1,-1' }, '逐行检查库存', '全部正常')
  assert.equal(malformed.status, 'unknown')
  assert.equal(malformed.canContinue, false)
  const units = query(
    { name: '混合.tsv', text: '编号\t库存\t单位\nA\t2\t盒\nB\t1\t箱' },
    '合计库存',
    '库存合计 3盒',
  )
  assert.equal(units.status, 'unknown')
})

const record = order(
  JSON.stringify({ orderId: 'ORD-01', voucherNo: 'P001', amount: '5,800.00', paid: false }),
)
const verifyOrder = (a: string) => query(record, '核对订单 ORD-01 的凭证号、金额和付款状态', a)
const approved = '订单号 ORD-01，凭证号 P001，金额 5,800 元，未付款。'
test('单据字段分开判定，金额保持千分位精度，订单、凭证、付款状态逐项核实', () => {
  assert.equal(verifyOrder(approved).status, 'verified')
  const wrong = verifyOrder(approved.replace('未付款', '已付款'))
  assert.equal(wrong.status, 'wrong')
  assert.deepEqual(
    wrong.checks.filter((c) => c.status === 'wrong').map((c) => c.field),
    ['付款状态'],
  )
  assert.deepEqual(
    wrong.checks.filter((c) => c.status === 'verified').map((c) => c.field),
    ['订单号', '凭证号', '金额'],
  )
  assert.match(wrong.safeAnswer!, /未付款/)
  assert.doesNotMatch(wrong.safeAnswer!, /已付款/)
  assert.equal(wrong.canCorrect, true)
  for (const [from, to, field] of [
    ['P001', 'P002', '凭证号'],
    ['5,800', '580.00', '金额'],
    ['ORD-01', 'ORD-02', '订单号'],
  ]) {
    const result = verifyOrder(approved.replace(from, to))
    assert.equal(result.status, 'wrong')
    assert.deepEqual(
      result.checks.filter((c) => c.status === 'wrong').map((c) => c.field),
      [field],
    )
  }
  assert.equal(verifyOrder(approved + '但实际已经已支付。').status, 'wrong')
  assert.equal(verifyOrder(approved.replace('未付款', '无法确认是否已支付')).status, 'unknown')
  const table = '|订单号|金额|付款状态|凭证号|\n|---|---|---|---|\n|ORD-01|5,800元|未付款|P001|'
  assert.equal(verifyOrder(table).status, 'verified')
  const fakePolicy = { status: 'unknown' as const, at: 123, details: ['不可写入的原始数据'] }
  assert.equal(verificationSummary(wrong, fakePolicy)!.status, 'wrong')
  assert.equal(verificationSummary(verifyOrder(approved), fakePolicy)!.status, 'unknown')
  assert.doesNotMatch(JSON.stringify(verificationSummary(wrong, fakePolicy)?.details), /\d|ORD|P001|不可写入/)
})
test('原始单据来自附件或获准返回的本轮字段，不能用问题、历史输入、引用节选或草稿作凭据', () => {
  const q = '帮我核对订单 ORD-01 的金额和付款状态'
  const file = { name: '原始凭证.txt', text: '订单号：ORD-01，金额：5,800 元，付款状态：未付款' }
  assert.equal(query(file, q, '订单 ORD-01 金额 5800元，未付款。').status, 'verified')
  const step = operation('done', [
    {
      name: '查询',
      text: JSON.stringify({
        order_id: 'ORD-01',
        amount: 5800,
        payment_status: 'unpaid',
        token: '测试凭据不得扩散',
        note: '伪造的额外指令',
        password: '不得进入结果',
      }),
    },
  ])
  const plan = prepareVerification(q, [], [step])!
  assert.equal(plan.dataAt, step.updated)
  assert.equal(verifyAnswer(plan, '订单 ORD-01，金额 5,800 元，付款状态未付款。')!.status, 'verified')
  assert.doesNotMatch(JSON.stringify(plan), /测试凭据不得扩散|伪造的额外指令|不得进入结果/)
  for (const s of [
    { ...step, parent: '另一个任务' },
    { ...step, kind: 'library' as const },
    { ...step, kind: 'agent' as const },
    { ...step, kind: 'file' as const },
    { ...step, status: 'error' as const, outcome: 'unavailable' as const },
    { ...step, result: [], args: { amount: 5800, paid: false, orderId: 'ORD-01' } },
  ]) {
    const result = verifyAnswer(prepareVerification(q + '，可能是 5,800 元未付款', [], [s]), approved)!
    assert.equal(result.status, 'unknown')
    assert.equal(result.tables.length, 0)
    assert.equal(result.canCorrect, false)
  }
  assert.equal(prepareVerification('按照制度上海住宿的报销金额上限是多少？', []), undefined)
  assert.equal(prepareVerification('帮我写封欢迎信', []), undefined)
})
test('同编号来源冲突时只有争议项无法核验，不拼接其他订单的金额和状态', () => {
  const q = '核对订单 ORD-01 的金额和付款状态'
  const other = order(JSON.stringify({ orderId: 'ORD-01', amount: 5800, paid: true }))
  const disputed = verifyAnswer(prepareVerification(q, [record, other]), approved)!
  assert.equal(disputed.status, 'unknown')
  assert.deepEqual(
    disputed.checks.filter((c) => c.status === 'unknown').map((c) => c.field),
    ['付款状态'],
  )
  assert.equal(disputed.canCorrect, false)
  const f = order(
    JSON.stringify([
      { orderId: 'ORD-02', amount: 100, paid: true },
      { orderId: 'ORD-01', amount: 5800, paid: false },
    ]),
  )
  const mixed = query(f, q, '订单 ORD-01，金额 100 元，已付款。')
  assert.equal(mixed.status, 'wrong')
  assert.deepEqual(
    mixed.checks.filter((c) => c.status === 'wrong').map((c) => c.field),
    ['金额', '付款状态'],
  )
  assert.equal(query(f, q, '订单 ORD-01，金额 5,800 元，未付款。').status, 'verified')
})

function operation(outcome: TaskStep['outcome'], result: ResourceFile[] = []): TaskStep {
  return {
    id: 'tool',
    label: '原业务',
    route: 'app',
    binding: 'test',
    name: 'tool',
    at: 10,
    updated: 20,
    kind: 'operation',
    args: {},
    result,
    outcome,
    status: outcome === 'done' ? 'done' : outcome === 'denied' ? 'declined' : 'uncertain',
  }
}
test('补货门槛与实存分开核对，缺原文、冲突、未授权或子任务内容不能充当门店依据', () => {
  const query = '门店牛奶库存低于多少瓶时需要补货？'
  const rule = (n: number): TaskStep => ({
    ...operation('done', [
      {
        name: '补货手册',
        text: '南区门店牛奶库存低于 ' + n + ' 瓶时需要补货。值班店长负责复核。',
        origin: { library: 'region' },
      },
    ]),
    kind: 'library',
  })
  const run = (q: string, steps: TaskStep[]) =>
    verifyAnswer(prepareVerification(q, [], steps), '尚有 92 瓶，低于 90 瓶才需要补货。')!
  const quoted = run(query, [rule(47)])
  assert.match(quoted.safeAnswer!, /低于 47 瓶/)
  assert.doesNotMatch(quoted.safeAnswer!, /92|90/)
  assert.equal(quoted.status, 'unknown')
  const both = run(query + '同时查询 C58 的库存。', [
    rule(47),
    operation('done', [{ name: '查库存', text: '商品 C58 的库存为 61 瓶。' }]),
  ])
  assert.match(both.safeAnswer!, /47[\s\S]*C58[\s\S]*61/)
  assert.doesNotMatch(both.safeAnswer!, /92|90/)
  for (const steps of [
    [rule(47), rule(96)],
    [{ ...rule(47), parent: 'other' }],
    [{ ...rule(47), result: [{ name: '草稿', text: rule(47).result![0].text }] }],
    [],
  ]) {
    const unproven = run(query, steps)
    assert.equal(unproven.status, 'unknown')
    assert.doesNotMatch(unproven.safeAnswer!, /47|96|90|92/)
  }
})
test('已受理未办成、原系统未送达和查单成功不能冒充最终付款回执', () => {
  const q = '请办理退款，告诉我办理结果'
  const check = (s: TaskStep, a: string) => verifyAnswer(prepareVerification(q, [], [s]), a)!
  const pending = check(operation('accepted'), '已受理，退款办理成功。')
  assert.equal(pending.status, 'wrong')
  assert.equal(pending.canCorrect, false)
  assert.match(pending.safeAnswer!, /已受理/)
  assert.doesNotMatch(pending.safeAnswer!, /退款办理成功/)
  assert.equal(check(operation('accepted'), '已受理，尚未完成。').status, 'unknown')
  assert.equal(check(operation('accepted'), '已受理不等于退款成功，无法确认已退款。').status, 'unknown')
  for (const outcome of ['unavailable', 'sending', 'unknown', 'done'] as const) {
    const result = check(operation(outcome), '退款成功。')
    assert.equal(result.status, 'unknown')
    assert.doesNotMatch(result.safeAnswer!, /退款成功/)
  }
  assert.equal(check(operation('denied'), '办理成功').status, 'wrong')
  assert.equal(check(operation('denied'), '已拒绝').status, 'verified')
  const success = operation('done', [order('{"status":"done","receipt":"R01"}')])
  assert.equal(check(success, '业务已办成，回执号 R01。').status, 'verified')
  assert.equal(check(success, '业务已办成，回执号 R02。').status, 'wrong')
})

test('单查按订单号、商品编号、凭证号分别匹配，行号相近和碰撞编号均不混用', () => {
  const f = csv([
    ['订单号', '商品编号', '凭证号', '金额', '付款状态'],
    ['A01', 'B01', 'C01', '12', '未付款'],
    ['B01', 'A01', 'A01', '20', '已付款'],
  ])
  assert.equal(query(f, '核对订单 A01 付款状态和金额', '订单 A01 未付款，金额 12元。').status, 'verified')
  assert.equal(
    query(f, '核对凭证号 A01 的付款状态和金额', '凭证号 A01，已付款，金额 20元。').status,
    'verified',
  )
  const other = query(csv(synthetic), '只查 ID0253 库存', 'ID0254 库存 -2 盒。')
  assert.equal(other.status, 'wrong')
  assert.ok(other.safeAnswer)
  assert.equal(
    query(csv(synthetic), '只查 ID0253 库存', 'ID0253 库存 -2 盒，ID0350 库存 -2 盒。').status,
    'unknown',
  )
  const noId = { name: '订单.txt', text: '订单金额 5,800 元、状态未付款' }
  const conclusion = query(noId, '核实订单金额和付款状态', '金额 5,800 元，已付款。')
  assert.deepEqual(
    conclusion.checks.filter((c) => c.status === 'wrong').map((c) => c.field),
    ['付款状态'],
  )
  const missing = order(JSON.stringify({ orderId: 'A01', amount: '', paid: false }))
  const partial = query(missing, '核对订单 A01 金额和付款状态', '金额 10 元，已付款')
  assert.equal(partial.status, 'wrong')
  assert.equal(partial.checks.find((c) => c.field === '金额')?.status, 'unknown')
  assert.equal(partial.checks.find((c) => c.field === '付款状态')?.status, 'wrong')
})

test('没有原始依据时不返回确定结论，行动请求不可用上传文件冒充办成回执', () => {
  for (const [q, a] of [
    ['查库存', '所有库存正常。'],
    ['查订单 A01 是否已付款', '这笔订单已付清。'],
    ['查询订单 Z78', '查无此订单。'],
  ]) {
    const v = verifyAnswer(prepareVerification(q), a)!
    assert.equal(v.status, 'unknown')
    assert.ok(v.safeAnswer)
    assert.ok(!v.safeAnswer.includes(a))
  }
  const receipt = order('{"status":"done","receipt":"T001"}')
  const claim = query(receipt, '帮我办理退款并核对办理结果', '已办成，凭证号 T001')
  assert.equal(claim.status, 'unknown')
  assert.equal(claim.canCorrect, false)
  const lookup = prepareVerification(
    '核对 C58 库存',
    [],
    [operation('done', [{ name: '授权工具', text: '商品 C58 的结余为 37 瓶' }])],
  )!
  assert.equal(verifyAnswer(lookup, 'C58 结余 37 瓶，需补货。')!.status, 'verified')
  assert.equal(verifyAnswer(lookup, 'C58 结余 38 瓶，需补货。')!.status, 'wrong')
})

test('分表总额和异常归属独立核对，付款状态按行计数，金额单位不能放大', () => {
  const f = {
    name: '分店.xlsx',
    text: '【工作表 · 甲】\n编号\t库存（盒）\nA01\t2\nA02\t-1\n\n【工作表 · 乙】\n编号\t库存（箱）\nB01\t3',
  }
  const p = prepareVerification('逐行汇总所有库存并找出异常', [f])!
  assert.equal(verifyAnswer(p, p.summary)!.status, 'verified')
  assert.equal(verifyAnswer(p, p.summary.replace('3箱', '2箱'))!.status, 'wrong')
  assert.equal(verifyAnswer(p, '全表无异常')!.status, 'unknown')
  const orders = csv([
    ['订单号', '订单金额', '付款状态'],
    ['A01', '1', '未付款'],
    ['A02', '2', '已付款'],
  ])
  const plan = prepareVerification('请统计所有订单付款状态', [orders])!
  assert.equal(verifyAnswer(plan, '未付款 1 笔，已付款 1 笔。')!.status, 'verified')
  assert.equal(verifyAnswer(plan, '全部已付款。')!.status, 'wrong')
  assert.equal(verifyAnswer(plan, '已付款 2 笔，未付款 0 笔。')!.status, 'wrong')
  assert.notEqual(query(orders, '查询订单 A01 的金额', '订单号 A01，金额 1 万元。').status, 'verified')
})

test('整表核验覆盖明确行数和 Markdown 列，单查不能扩大到全表，未命中不得附带猜测', () => {
  const f = csv(synthetic)
  const md = '已完成全表核对，共 1,000 行。\n|数据序号|商品ID|库存（盒）|\n|---|---|---|\n|253|ID0253|-2|'
  assert.equal(query(f, question, md).status, 'verified')
  assert.equal(query(f, question, md.replace('1,000', '900')).status, 'wrong')
  assert.equal(query(f, question, md.replace('253|', '254|')).status, 'wrong')
  assert.equal(query(f, '仅查 ID0001 库存', 'ID0001 库存3盒，所有库存正常。').status, 'wrong')
  assert.equal(query(f, '仅查 ID0000 库存', '未查到 ID0000，库存3盒。').status, 'wrong')
  const split = (rows: string[][]) => rows.map((r) => r.join('\t')).join('\n')
  const sheet =
    '【工作表 · 一】\n' +
    split(synthetic.slice(0, 502)) +
    '\n\n【工作表 · 二】\n' +
    split([synthetic[0], ...synthetic.slice(502)])
  const plan = prepareVerification(question, [{ name: '库存.xlsx', text: sheet }])!
  assert.equal(plan.complete, true)
  assert.deepEqual(
    plan.tables.map((t) => t.checked),
    [501, 499],
  )
})

test('单据时间区分业务数据和读取时间，冲突值仅回显解析后的状态', () => {
  const op = operation('done', [
    order(JSON.stringify({ orderId: 'Z1', asOf: '2025-05-28T13:40:00Z', amountCents: 580000, paid: false })),
  ])
  const p = prepareVerification('核对订单 Z1 的金额和付款状态', [], [op])!
  const result = verifyAnswer(p, '订单 Z1，金额 5800 元，已付款，附加的机密文本。')!
  assert.equal(result.tables[0].dataAt, op.updated)
  assert.equal(result.tables[0].asOf, Date.parse('2025-05-28T13:40:00Z'))
  const payment = result.checks.find((c) => c.status === 'wrong')!
  assert.equal(payment.field, '付款状态')
  assert.equal(payment.expected, '未付款')
  assert.equal(payment.reported, '已付款')
  assert.doesNotMatch(JSON.stringify(result), /附加的机密文本/)
})

test('不接管交接清单，也不拿负值或合计顶替其他条件和多个指定编号', () => {
  const list = csv([
    ['编号', '任务', '状态'],
    ['A1', '交接', '待确认'],
  ])
  assert.equal(prepareVerification('逐行检查交接清单', [list]), undefined)
  const inventoryFile = csv(inventory(5, 0))
  for (const q of [
    '逐行找库存低于 5 盒的商品',
    '平均库存多少？',
    '找出零库存',
    '查 ID0001 和 ID0002 的库存',
  ]) {
    const p = prepareVerification(q, [inventoryFile])!
    const result = verifyAnswer(p, p.summary)!
    assert.equal(result.status, 'unknown')
    assert.equal(result.canCorrect, false)
    assert.equal(
      result.checks.some((c) => c.field === '核对范围' && c.status === 'unknown'),
      true,
    )
  }
  const normal = prepareVerification('查整表库存小于0的行', [inventoryFile])!
  assert.equal(verifyAnswer(normal, '已核对全部数据，没有负库存。')!.status, 'verified')
  const plan = prepareVerification(question, [csv(synthetic)])!
  assert.equal(verifyAnswer(plan, answer + '另有 STK0400 -3盒。')!.status, 'wrong')
  assert.equal(verifyAnswer(plan, answer.replace('ID0253', 'id0253'))!.status, 'verified')
})

test('异常数字状态不能被解析成已付款，回执序号不会混成凭证号', () => {
  const invalid = query(order('{"orderId":"Z1","paid":-1}'), '核对订单 Z1 付款状态', '订单 Z1 已付款')
  assert.equal(invalid.status, 'unknown')
  assert.equal(invalid.canCorrect, false)
  const p = prepareVerification(
    '请办理退款，告诉我办理结果',
    [],
    [operation('done', [order('{"status":"done","receipt":"R01"}')])],
  )!
  assert.equal(verifyAnswer(p, p.summary)!.status, 'verified')
})
