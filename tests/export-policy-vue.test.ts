import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileScript, parse } from 'vue/compiler-sfc'

test('SEC-01 · 下载与复制管理面板可生产编译，所有禁用操作有外层恢复提示', () => {
  const filename = 'ExportPolicyPanel.vue'
  const source = readFileSync(new URL('../src/components/' + filename, import.meta.url), 'utf8')
  const { descriptor, errors } = parse(source, { filename })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'export-policy', isProd: true, inlineTemplate: true })
  for (const action of ['添加授权', '核对范围', '确认授权', '确认收回', '解除团队只读'])
    assert.ok(script.content.includes(action))
  const buttons = source.match(/<Btn\s/g) || []
  assert.ok(buttons.length)
  assert.equal((source.match(/<span\s+[^>]*:title="[^"]+"\s*>\s*<Btn\b/g) || []).length, buttons.length)
  assert.equal((source.match(/:why="/g) || []).length, buttons.length)
})

test('SEC-01 · 草稿与临时试用复制由服务端授权，只复制授权返回的内容', () => {
  const filename = 'Chat.vue'
  const source = readFileSync(new URL('../src/components/' + filename, import.meta.url), 'utf8')
  const { descriptor, errors } = parse(source, { filename })
  assert.deepEqual(errors, [])
  const script = compileScript(descriptor, { id: 'chat', isProd: true, inlineTemplate: true })
  assert.match(script.content, /copyTrial/)
  assert.match(source, /intoClipboard\(result.answer\)/)
  assert.doesNotMatch(source, /intoClipboard\((?:m|row)\.answer\)/)
  assert.match(source, /:why="copyWhy\(m\)"/)
})
