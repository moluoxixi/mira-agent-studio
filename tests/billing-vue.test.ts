import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { compileScript, parse } from 'vue/compiler-sfc'

// Exercise the production template parser too. A formatter can turn multiple
// inline statements into a handler that passes type checking but fails here.
const root = new URL('../src/', import.meta.url)
const components = readdirSync(new URL('components/', root))
  .filter((name) => /^(Billing|Log).*\.vue$/.test(name))
  .map((name) => 'components/' + name)
for (const filename of ['pages/Usage.vue', 'pages/Logs.vue', ...components]) {
  test('生产模板编译 · ' + filename, () => {
    const code = readFileSync(new URL(filename, root), 'utf8')
    const { descriptor, errors } = parse(code, { filename })
    assert.deepEqual(errors, [])
    assert.ok(descriptor.template)
    const result = compileScript(descriptor, { id: filename, inlineTemplate: true, isProd: true })
    // Vue may emit an invalid parenthesised expression without reporting it.
    // Parse the generated render function before treating the check as a pass.
    const output = ts.transpileModule(result.content, {
      fileName: filename + '.ts',
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
    })
    assert.deepEqual(output.diagnostics?.map((d) => d.messageText) || [], [])
    assert.ok(output.outputText.length)
  })
}
