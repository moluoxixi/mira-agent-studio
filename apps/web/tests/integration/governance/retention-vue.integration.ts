import assert from 'node:assert/strict'
import test from 'node:test'
import { assertGuardedButtons, compileView } from '../../helpers/vue.ts'

test('数据保留 · 中文策略面板与确认弹层可编译，禁用操作有可悬停说明', () => {
  const { source, content } = compileView('modules/management/governance/components/RetentionPanel/index.vue')
  assert.ok(content.includes('脱敏预览'))
  assertGuardedButtons(source)
})
