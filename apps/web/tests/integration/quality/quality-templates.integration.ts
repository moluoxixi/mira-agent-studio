import { readdirSync } from 'node:fs'
import test from 'node:test'
import { compileView } from '../../helpers/vue.ts'

test('QA · 题库、纠错、复核与编辑页的生产模板可以编译', () => {
  const src = new URL('../../../src/', import.meta.url)
  const parts = ['quality', 'knowledge'].flatMap((feature) => {
    const prefix = 'features/' + feature + '/components/'
    return readdirSync(new URL(prefix, src))
      .filter((name) => /^(Quality|PolicyDoc).*\.vue$/.test(name))
      .map((name) => prefix + name)
  })
  const files = [
    'features/agents/pages/Editor.vue',
    ...readdirSync(new URL('features/agents/components/', src))
      .filter((name) => name.endsWith('.vue'))
      .map((name) => 'features/agents/components/' + name),
    'features/quality/pages/Reviews.vue',
    'features/quality/pages/Quality.vue',
    'features/agents/components/Checks.vue',
    ...parts,
  ]
  for (const filename of files) compileView(filename)
})
