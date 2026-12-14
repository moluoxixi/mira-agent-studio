import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { compileScript, parse } from 'vue/compiler-sfc'

for (const file of [
  'pages/Home',
  'components/InboxBadge',
  'components/InboxList',
  'components/InboxHandover',
]) {
  test('首页生产模板及事件编译 · ' + file, () => {
    const filename = file + '.vue'
    const { descriptor, errors } = parse(
      readFileSync(new URL('../src/' + filename, import.meta.url), 'utf8'),
      { filename },
    )
    assert.deepEqual(errors, [])
    assert.ok(descriptor.template)
    const { content } = compileScript(descriptor, { id: filename, inlineTemplate: true, isProd: true })
    const result = ts.transpileModule(content, {
      fileName: filename + '.ts',
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
    })
    assert.deepEqual(result.diagnostics?.map((d) => d.messageText) || [], [])
    assert.ok(result.outputText.length)
  })
}
