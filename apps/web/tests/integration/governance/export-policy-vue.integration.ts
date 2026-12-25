import assert from 'node:assert/strict'
import test from 'node:test'
import { assertGuardedButtons, compileView } from '../../helpers/vue.ts'

test('SEC-01 · 下载与复制管理面板可生产编译，所有禁用操作有外层恢复提示', () => {
  const { source, content } = compileView(
    'modules/management/governance/components/ExportPolicyPanel/index.vue',
  )
  for (const action of ['添加授权', '核对范围', '确认授权', '确认收回', '解除团队只读'])
    assert.ok(content.includes(action))
  assertGuardedButtons(source)
})

test('SEC-01 · 草稿与临时试用复制由服务端授权，只复制授权返回的内容', () => {
  const { source, content } = compileView('modules/workbench/chat/components/Chat/index.vue')
  assert.match(content, /copyTrial/)
  assert.match(source, /intoClipboard\(result.answer\)/)
  assert.doesNotMatch(source, /intoClipboard\((?:m|row)\.answer\)/)
  assert.match(source, /:why="copyWhy\(m\)"/)
})
