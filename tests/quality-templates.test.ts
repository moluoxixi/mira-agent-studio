import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { parse, compileScript } from 'vue/compiler-sfc'

// Type checking alone can miss event expressions broken by formatting.
// Compile the actual templates in memory, without bundling the application.
test('QA · 题库、纠错、复核与编辑页的生产模板可以编译', () => {
  const src = new URL('../src/', import.meta.url)
  const parts = readdirSync(new URL('components/', src))
    .filter((name) => /^(Quality|PolicyDoc).*\.vue$/.test(name))
    .map((name) => 'components/' + name)
  const files = [
    'pages/Editor.vue',
    'pages/Reviews.vue',
    'pages/Quality.vue',
    'components/Checks.vue',
    ...parts,
  ]
  for (const filename of files) {
    const input = readFileSync(new URL(filename, src), 'utf8')
    const { descriptor, errors } = parse(input, { filename })
    assert.deepEqual(errors, [], filename)
    assert.ok(descriptor.template, filename)
    assert.doesNotThrow(
      () => compileScript(descriptor, { id: 'quality', isProd: true, inlineTemplate: true }),
      filename,
    )
  }
})
