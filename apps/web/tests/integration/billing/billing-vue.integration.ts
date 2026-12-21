import { readdirSync } from 'node:fs'
import test from 'node:test'
import { compileView } from '../../helpers/vue.ts'

const root = new URL('../../../src/', import.meta.url)
const components = ['billing', 'logs'].flatMap((feature) => {
  const prefix = 'features/' + feature + '/components/'
  return readdirSync(new URL(prefix, root))
    .filter((name) => /^(Billing|Log).*\.vue$/.test(name))
    .map((name) => prefix + name)
})
for (const filename of ['features/billing/pages/Usage.vue', 'features/logs/pages/Logs.vue', ...components]) {
  test('生产模板编译 · ' + filename, () => {
    compileView(filename)
  })
}
