import { readFileSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import ts from 'typescript'
import { compileScript, parse } from 'vue/compiler-sfc'

test('恢复管理与接任面板可经生产模板编译，禁用控件由外层提供恢复提示', () => {
  const root = new URL('../src/', import.meta.url)
  const names = readdirSync(new URL('components/', root)).filter((n) => /^Recovery.*\.vue$/.test(n))
  assert.ok(names.includes('RecoveryHandover.vue') && names.includes('RecoveryPanel.vue'))
  for (const filename of ['pages/Platform.vue', ...names.map((n) => 'components/' + n)]) {
    const code = readFileSync(new URL(filename, root), 'utf8')
    const { descriptor, errors } = parse(code, { filename })
    assert.deepEqual(errors, [])
    const compiled = compileScript(descriptor, { id: filename, inlineTemplate: true, isProd: true })
    const result = ts.transpileModule(compiled.content, {
      fileName: filename + '.ts',
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
    })
    assert.deepEqual(result.diagnostics?.map((d) => d.messageText) || [], [])
    assert.ok(result.outputText.length)
    if (filename.endsWith('RecoveryButton.vue')) assert.match(code, /<span[^>]+:title="why"/)
    if (filename === 'pages/Platform.vue') assert.match(code, /<RecoveryPanel/)
  }
})
