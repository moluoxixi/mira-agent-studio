import test from 'node:test'
import assert from 'node:assert/strict'
import { localText } from './models.ts'
test('时间断词只处理中文短称呼和相邻时间词，保留结构化消息', () => {
  assert.equal(localText('整理时间', '小张今晚开会'), '小张 今晚 开会')
  assert.equal(
    localText('整理时间', '小林周二补货，老周下周五下午盘点'),
    '小林 周二 补货，老周 下周五下午 盘点',
  )
  assert.equal(localText('整理时间', '「小张今晚开会」'), '「小张今晚开会」')
  assert.equal(localText('逐字转写', '小张今晚开会'), '小张今晚开会')
})
