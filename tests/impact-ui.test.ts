import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import { compileScript, parse } from 'vue/compiler-sfc'
import { confirmImpact, registerImpactDialog, type ImpactPreview } from '../shared/impact.ts'

test('取消、未挂载或新清单未获确认时，不能向服务器重交旧锁', async (t) => {
  const current: ImpactPreview = { title: '调整工具', items: [], changes: [], changed: false, lock: 'first' }
  t.after(() => registerImpactDialog())
  await assert.rejects(confirmImpact(current), /已取消/)
  registerImpactDialog(async (p) => !p.changed)
  assert.equal(await confirmImpact(current), 'first')
  const changed = { ...current, changed: true, lock: 'second' }
  await assert.rejects(confirmImpact(changed), /已取消/)
  registerImpactDialog(async (p) => p.changed)
  assert.equal(await confirmImpact(changed), 'second')
})

for (const component of ['ImpactDialog', 'ImpactPanel', 'ImpactDetails', 'ImpactNotices']) {
  test('生产模板与渲染函数 · ' + component, () => {
    const filename = component + '.vue'
    const source = readFileSync(new URL('../src/components/' + filename, import.meta.url), 'utf8')
    const { descriptor, errors } = parse(source, { filename })
    assert.deepEqual(errors, [])
    assert.ok(descriptor.template)
    const render = compileScript(descriptor, { id: filename, inlineTemplate: true, isProd: true })
    const output = ts.transpileModule(render.content, {
      fileName: filename + '.ts',
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
    })
    assert.deepEqual(output.diagnostics?.map((d) => d.messageText) || [], [])
    assert.ok(output.outputText.length)
  })
}
