import { readdirSync } from 'node:fs'
import test from 'node:test'
import { compileView } from '../../helpers/vue.ts'

test('QA · 题库、纠错、复核与编辑页的生产模板可以编译', () => {
  const src = new URL('../../../src/', import.meta.url)
  for (const folder of [
    'management/quality',
    'management/reviews',
    'resources/knowledge',
    'workbench/agent',
  ]) {
    const prefix = 'modules/' + folder + '/'
    for (const file of readdirSync(new URL(prefix, src), { recursive: true, encoding: 'utf8' })) {
      if (file.endsWith('.vue')) compileView(prefix + file)
    }
  }
})
