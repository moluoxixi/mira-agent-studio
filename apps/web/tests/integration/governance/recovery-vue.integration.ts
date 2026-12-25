import { readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { compileView } from '../../helpers/vue.ts'

test('恢复管理与接任面板可经生产模板编译，禁用控件由外层提供恢复提示', () => {
  const root = new URL('../../../src/', import.meta.url)
  const names = readdirSync(new URL('modules/management/recovery/components/', root)).filter((n) =>
    /^Recovery/.test(n),
  )
  assert.ok(names.includes('RecoveryHandover') && names.includes('RecoveryPanel'))
  for (const filename of [
    'modules/settings/platform/index.vue',
    'components/BaseButton/index.vue',
    ...names.map((n) => 'modules/management/recovery/components/' + n + '/index.vue'),
  ]) {
    const { source: code } = compileView(filename)
    if (filename === 'components/BaseButton/index.vue') {
      assert.match(code, /<span[^>]+:tabindex="why/)
      assert.match(code, /role="tooltip"/)
      assert.match(code, /:disabled="!!why"/)
    }
    if (filename === 'modules/settings/platform/index.vue') assert.match(code, /<RecoveryPanel/)
  }
})
