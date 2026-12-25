import assert from 'node:assert/strict'
import test from 'node:test'
import { continuationNotice } from './continuation.ts'

const one = '| 负责人 | 事项 |\n| --- | --- |\n| 甲 | 清点 |'
const before = { agent: 'a', v: 1, status: 'done' as const, answer: one + '\n| 乙 | 复核 |' }
const after = { ...before, answer: one, continued: true }
test('同一可见表格续办结果行数减少或仅带入前 1500 字时提醒人工核对', () => {
  assert.match(continuationNotice(before, after), /2 行减至 1 行/)
  assert.match(continuationNotice({ ...before, answer: '甲'.repeat(1501) }, after), /1500/)
  assert.equal(continuationNotice(before, { ...before, continued: true }), '')
  assert.equal(continuationNotice(before, { ...after, answer: '只用一句话概括' }), '')
})
test('未引用、已封存、不同授权版本与处理中结果不显示上一轮行数', () => {
  assert.equal(continuationNotice(undefined, after), '')
  assert.equal(continuationNotice({ ...before, hidden: true }, after), '')
  for (const changes of [
    { continued: false },
    { hidden: true },
    { agent: 'b' },
    { v: 2 },
    { status: 'paused' as const },
  ])
    assert.equal(continuationNotice(before, { ...after, ...changes }), '')
})
