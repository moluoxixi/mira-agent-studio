import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileScript, parse } from 'vue/compiler-sfc'
import ts from 'typescript'

for (const filename of [
  'pages/Catalog.vue',
  'components/SkillDistribution.vue',
  'components/SkillDistributionDialog.vue',
  'components/SkillDistributionButton.vue',
]) {
  test('SEC-18 · 生产模板及事件处理器编译 ' + filename, () => {
    const code = readFileSync(new URL('../src/' + filename, import.meta.url), 'utf8')
    const { descriptor, errors } = parse(code, { filename })
    assert.deepEqual(errors, [])
    assert.ok(descriptor.template)
    const result = compileScript(descriptor, { id: filename, inlineTemplate: true, isProd: true })
    const output = ts.transpileModule(result.content, {
      fileName: filename + '.ts',
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
    })
    assert.deepEqual(output.diagnostics?.map((d) => d.messageText) || [], [])
    assert.ok(output.outputText.length)
  })
}
