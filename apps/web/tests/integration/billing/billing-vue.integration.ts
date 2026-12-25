import { readdirSync } from 'node:fs'
import test from 'node:test'
import { compileView } from '../../helpers/vue.ts'

const root = new URL('../../../src/', import.meta.url)
const components = ['usage', 'logs'].flatMap((feature) => {
  const prefix = 'modules/management/' + feature + '/components/'
  return readdirSync(new URL(prefix, root))
    .filter((name) => /^(Billing|Log)/.test(name))
    .map((name) => prefix + name + '/index.vue')
})
for (const filename of [
  'modules/management/usage/index.vue',
  'modules/management/logs/index.vue',
  ...components,
]) {
  test('生产模板编译 · ' + filename, () => {
    compileView(filename)
  })
}
