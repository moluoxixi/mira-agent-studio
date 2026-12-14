import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileScript, parse } from 'vue/compiler-sfc'

test('数据保留 · 中文策略面板与确认弹层可编译，禁用操作有可悬停说明', () => {
  const filename = 'RetentionPanel.vue'
  const source = readFileSync(new URL('../src/components/' + filename, import.meta.url), 'utf8')
  const { descriptor, errors } = parse(source, { filename })
  assert.deepEqual(errors, [])
  const compiled = compileScript(descriptor, { id: 'retention', isProd: true, inlineTemplate: true })
  assert.ok(compiled.content.includes('脱敏预览'))
  assert.equal(
    (source.match(/<Btn\s/g) || []).length,
    (source.match(/<span\s+[^>]*:title="[^"]+"\s*>\s*<Btn\b/g) || []).length,
  )
})
