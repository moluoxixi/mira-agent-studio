import assert from 'node:assert/strict'
import test from 'node:test'
import { Failure } from '../core/public.ts'
import { VerificationTable } from './table.ts'

test('T15 · select the named worksheet and preserve original line numbers across hidden gaps', () => {
  const source = '【工作表 · 北店】\n编号\t状态\nA\t完成\n\n【工作表 · 南店】\n\n编号\t状态\n\nA\t待核'
  const answer = '【工作表 · 南店】\n编号\t状态\nA\t待核\n\n【工作表 · 北店】\n编号\t状态\nA\t待核'
  assert.deepEqual(VerificationTable.tables(source), ['北店', '南店'])
  assert.deepEqual(VerificationTable.tables('请核对附件。'), [])
  assert.deepEqual(VerificationTable.tables('【工作表 · 格式有误'), [])
  assert.deepEqual(VerificationTable.tables('【工作表 · 封面】\n仅为说明\n\n' + source), ['北店', '南店'])
  const south = VerificationTable.open(source, answer, '南店')
  assert.equal(south.check(1).sourceRow, 4)
  assert.equal(south.check(1).state, 'confirmed')
  assert.equal(VerificationTable.open(source, answer, '北店').check(1).state, 'deviation')
  assert.equal(VerificationTable.open(source, '编号,状态\nA,待核', '南店').check(1).state, 'indeterminate')
  assert.throws(() => VerificationTable.open(source, answer, '东店'), Failure)
  assert.throws(() => VerificationTable.open(source.replace('南店', '北店'), answer, '北店'), Failure)
})

test('T15 · preview omits unrecognized columns and bounds Unicode samples', () => {
  const source = '编号,备注,状态\nA,不得展示,' + '📦'.repeat(81)
  const table = VerificationTable.open(source, '编号,状态\nA,回答\nB,回答\nB,重复条目', 'Sheet1')
  assert.deepEqual(table.preview(), {
    totalRows: 1,
    skippedColumns: 1,
    columns: ['编号', '状态'],
    samples: [{ sourceRow: 2, cells: ['A', '📦'.repeat(79) + '…'] }],
  })
  assert.equal(table.extraAnswerRows, 2)
  assert.equal(table.check(1).state, 'indeterminate')
})

test('T15 · exact decimal comparison, original line numbers and authorized correction', () => {
  const source = '编号,金额(元),状态\n"甲\n乙",9999999999999999.99,已受理\nB,0.00,未知'
  const answer = '编号,金额(分),状态\n"甲\n乙",1,已办成\nB,0,未知'
  const sheet = VerificationTable.open(source, answer, 'Sheet1')
  assert.equal(sheet.check(1).state, 'deviation')
  assert.equal(sheet.correction(1).amountFen, '999999999999999999')
  assert.deepEqual(sheet.check(2), { sourceRow: 4, state: 'confirmed', reason: 'matched' })
  assert.throws(() => sheet.correction(2), Failure)
})

test('T15 · refund states must agree with exact values on both sides', () => {
  const header = '编号,金额(元),退款(分),状态\nA,'
  for (const row of [
    '100,0,已全额退款',
    '100,9999,全额退款',
    '0,0,已全额退款',
    '100,0,已退款',
    '100,0,部分退款',
    '100,10000,部分退款',
    '100,1,未退款',
    '100,1,未付款',
    '100,1,未支付',
    '100,1,UNPAID',
  ]) {
    const table = VerificationTable.open(header + row, header + row, 'Sheet1')
    assert.equal(table.check(1).state, 'indeterminate', row)
    assert.throws(() => table.correction(1), Failure)
    const invalidAnswer = VerificationTable.open(header + '100,10000,已全额退款', header + row, 'Sheet1')
    assert.equal(invalidAnswer.check(1).reason, 'ambiguous_answer', row)
  }
  for (const row of [
    '100,10000,已全额退款',
    '100,1,部分退款',
    '100,9999,部分退款',
    '100,0,未退款',
    '100,0,未付款',
    '100,0,unpaid',
    '100,10000,已退款',
  ])
    assert.equal(
      VerificationTable.open(header + row, header + row, 'Sheet1').check(1).state,
      'confirmed',
      row,
    )
  assert.equal(
    VerificationTable.open(header + '100,1,部分退款', header + '100,2,部分退款', 'Sheet1').check(1).state,
    'deviation',
  )
})

test('T15 · invalid source, unsupported units and incomplete claims are never confirmations', () => {
  for (const source of [
    '编号,数量\nA,1',
    '编号,金额(元)\nA,1.001',
    '编号,金额(元),退款(元)\nA,1,2',
    '编号,数量,单位\nA,=1,件',
    '编号,状态\nA,已办成\nA,已办成',
  ]) {
    assert.equal(VerificationTable.open(source, source, 'Sheet1').check(1).state, 'indeterminate')
  }
  const valid = '编号,状态\nA,已受理'
  assert.equal(VerificationTable.open(valid, '有结果', 'Sheet1').check(1).state, 'indeterminate')
  assert.throws(() => VerificationTable.open('编号,状态\n"A,已受理', valid, 'Sheet1'), Failure)
  assert.throws(() => VerificationTable.open(valid, valid, 'Sheet2'), Failure)
})
