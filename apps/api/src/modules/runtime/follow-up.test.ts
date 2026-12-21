import assert from 'node:assert/strict'
import test from 'node:test'
import { followUp } from './follow-up.ts'

const rows = '| 值班 | 事项 |\n| --- | --- |\n| 甲 | 清点 |\n| 乙 | 复核 "A" |'
const edit = '将第二项改为补货'
test('本地数字员工仅引用复核通过的一轮表格，逐行作为数据，本轮输入独立保留', () => {
  const { question, instructions } = followUp(edit, '不属于本轮的内容', rows, true)
  assert.ok(question.endsWith('\n本轮补充：' + edit))
  assert.deepEqual(
    question
      .split('\n')
      .slice(1, -1)
      .map((s) => JSON.parse(s)),
    rows.split('\n'),
  )
  assert.match(instructions.join(''), /按原顺序保留所有行/)
  assert.doesNotMatch(instructions.join('') + question, /不属于本轮|待办之外/)
  assert.doesNotMatch(instructions.join(''), /值班|清点|复核 "A"/)
})
test('无上一轮、普通会话、工具规划和非表格续办不改写问题或重复引用对话', () => {
  assert.deepEqual(followUp(edit, undefined, undefined, true), { question: edit, instructions: [] })
  for (const compact of [true, false]) {
    const plain = followUp(edit, undefined, '仅核对价格', compact)
    assert.equal(plain.question, edit)
    assert.deepEqual(JSON.parse(plain.instructions[1]), { previous: '仅核对价格' })
    const chat = followUp(edit, rows, undefined, compact)
    assert.equal(chat.question, edit)
    assert.match(chat.instructions.join(''), /原顺序/)
    assert.doesNotMatch(chat.instructions.join(''), /值班/)
  }
  const planned = followUp(edit, undefined, rows, false)
  assert.equal(planned.question, edit)
  assert.deepEqual(JSON.parse(planned.instructions[1]), { previous: rows })
})
