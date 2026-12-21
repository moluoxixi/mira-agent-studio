import { readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { compileView } from '../../helpers/vue.ts'

test('恢复管理与接任面板可经生产模板编译，禁用控件由外层提供恢复提示', () => {
  const root = new URL('../../../src/', import.meta.url)
  const names = readdirSync(new URL('features/recovery/components/', root)).filter((n) =>
    /^Recovery.*\.vue$/.test(n),
  )
  assert.ok(names.includes('RecoveryHandover.vue') && names.includes('RecoveryPanel.vue'))
  for (const filename of [
    'features/platform/pages/Platform.vue',
    'shared/ui/Button.vue',
    ...names.map((n) => 'features/recovery/components/' + n),
  ]) {
    const { source: code } = compileView(filename)
    if (filename === 'shared/ui/Button.vue') {
      assert.match(code, /<span[^>]+:tabindex="why/)
      assert.match(code, /role="tooltip"/)
      assert.match(code, /:disabled="!!why"/)
    }
    if (filename === 'features/platform/pages/Platform.vue') assert.match(code, /<RecoveryPanel/)
  }
})
