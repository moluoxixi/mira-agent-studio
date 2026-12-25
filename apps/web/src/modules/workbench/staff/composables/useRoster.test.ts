import { shallowRef } from 'vue'
import test from 'node:test'
import assert from 'node:assert/strict'
import type { StaffBoard } from '@mira/domain/staff'
import { useRoster } from './useRoster.ts'

test('名册搜索排除当前员工时收起交办操作，恢复搜索或改选后只展示当前人', () => {
  const board = shallowRef({
    current: 'a',
    roster: [
      { id: 'a', name: '小勤', code: 'AI-01', title: '交接跟进员', department: '门店' },
      { id: 'b', name: '小周', code: 'AI-02', title: '订单跟进员', department: '调度' },
    ],
  } as StaffBoard)
  const { search, visible, showCurrent } = useRoster(board)
  for (const key of ['小周', 'ai-02', ' 调度 ', '订单', '没有这一项']) {
    search.value = key
    assert.equal(showCurrent.value, false)
    assert.deepEqual(
      visible.value.map((e) => e.id),
      key === '没有这一项' ? [] : ['b'],
    )
  }
  search.value = ''
  assert.equal(showCurrent.value, true)
  search.value = '订单'
  board.value = { ...board.value, current: 'b' }
  assert.equal(showCurrent.value, true)
  board.value = { ...board.value, roster: [] }
  assert.equal(showCurrent.value, false)
})
