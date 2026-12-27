import assert from 'node:assert/strict'
import test from 'node:test'
import { amountE8, statement, yuan } from './useCurrency.ts'

test('T31 · 金额按一亿分之一元精确换算，不接受科学计数或隐式四舍五入', () => {
  assert.equal(yuan(1), '0.00000001')
  assert.equal(yuan(-129000000), '-1.29')
  assert.equal(yuan(300000000), '3.00')
  assert.equal(yuan(Number.MAX_SAFE_INTEGER), '90071992.54740991')
  for (const exact of [0, 1, 29, 12300000, 100000000, Number.MAX_SAFE_INTEGER])
    assert.equal(amountE8(yuan(exact)), exact)
  for (const invalid of ['0.123456789', '90071992.54740992', '-1', '1e5', '', ' ', '0x1', '1.']) {
    assert.throws(() => amountE8(invalid))
  }
})

test('T31 · 批量账单须逐行对应已结算的原调用，二次更正必须填写原回执', () => {
  const calls = [
    { origin: 'one', state: 'settled', revision: 1, actualE8: 10 },
    { origin: 'two', state: 'settled', revision: 2, actualE8: 29 },
  ]
  const lines = 'one\tticket-1\t0.00000011\r\ntwo\tticket-2\t0.00000020\toriginal-ticket'
  assert.deepEqual(statement(lines, calls), {
    deltaE8: -8,
    items: [
      { origin: 'one', receipt: 'ticket-1', expectedRevision: 1, actualE8: 11 },
      {
        origin: 'two',
        receipt: 'ticket-2',
        expectedRevision: 2,
        actualE8: 20,
        previousReceipt: 'original-ticket',
      },
    ],
  })
  for (const bad of [
    '',
    lines + '\n' + lines,
    'new\tticket\t1',
    'two\tticket\t1',
    'one\tticket\t-1',
    'one\tticket\t1\tf\textra',
    'one\tticket\t1\tticket',
    Array(501).fill('one\tticket\t1').join('\n'),
  ]) {
    assert.throws(() => statement(bad, calls))
  }
  assert.throws(() => statement('one\tticket\t1', [{ ...calls[0], state: 'held' }]))
})

test('T31 · 只对已确认未决的原调用补登，核实计费单位、价格、零费用和上次回执', () => {
  const calls = [
    { origin: 'm', state: 'sent', revision: 0, unit: 'token', unitE8: 2, priceRevision: 5 },
    { origin: 'k', state: 'sent', revision: 0, unit: 'request', unitE8: 3, priceRevision: 8 },
    { origin: 's', state: 'settled', revision: 1, actualE8: 14, receipt: 'last' },
    { origin: 'a', state: 'sent' },
  ]
  const plan = statement('m\tp1\t0.00000014\t7\nk\tp2\t0\t0\ns\tp3\t0.00000010\tlast', calls)
  assert.equal(plan.deltaE8, 10)
  assert.deepEqual(plan.items[0], {
    origin: 'm',
    receipt: 'p1',
    expectedRevision: 0,
    actualE8: 14,
    quantity: 7,
    priceRevision: 5,
  })
  assert.deepEqual(plan.items[1], {
    origin: 'k',
    receipt: 'p2',
    expectedRevision: 0,
    actualE8: 0,
    quantity: 0,
    priceRevision: 8,
  })
  for (const text of [
    'a\tp1\t0\t0',
    'm\tp1\t0',
    'm\tp1\t0\t1',
    'm\tp1\t0\t1.2',
    'k\tp1\t0.00000006\t2',
    's\tp1\t0',
    's\tp1\t0\twrong',
    'm\toriginal\t0\t0',
  ])
    assert.throws(() => statement(text, calls))
})
