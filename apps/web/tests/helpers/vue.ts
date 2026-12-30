import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { compile, createSSRApp, defineComponent, h, type Component } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { compileScript, parse } from 'vue/compiler-sfc'

// A formatter can turn inline event statements into invalid expressions that
// pass type checking. Parse the generated render function in production mode.
export function compileView(filename: string) {
  const source = readFileSync(new URL('../../src/' + filename, import.meta.url), 'utf8')
  const { descriptor, errors } = parse(source, { filename })
  assert.deepEqual(errors, [], filename)
  assert.ok(descriptor.template && descriptor.scriptSetup, filename)
  const { content } = compileScript(descriptor, { id: filename, inlineTemplate: true, isProd: true })
  const output = ts.transpileModule(content, {
    fileName: filename + '.ts',
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
  })
  assert.deepEqual(output.diagnostics?.map((d) => d.messageText) || [], [], filename)
  assert.ok(output.outputText.length, filename)
  return { source, content, descriptor }
}

export function renderView(filename: string, page: object) {
  const { descriptor } = compileView(filename + '.vue')
  const template = descriptor.template!.content
  // Keep child components shallow while compiling named models and slots as Vue.
  const components: Record<string, Component> = {}
  for (const [, tag] of template.matchAll(/<([A-Z]\w*)\b/g)) {
    components[tag] ??= defineComponent({
      inheritAttrs: false,
      setup(_, { attrs, slots }) {
        return () => h(tag, attrs, slots.default?.())
      },
    })
  }
  const render = compile(template)
  return () => renderToString(createSSRApp({ components, setup: () => ({ ...page }), render }))
}

// Panels using only guarded actions must supply a reason to the shared button.
// Its focusable wrapper owns the tooltip, including for native disabled controls.
export function assertGuardedButtons(source: string) {
  const buttons = source.match(/<Btn\b(?:"[^"]*"|'[^']*'|[^>"'])*>/g) || []
  assert.ok(buttons.length)
  for (const button of buttons) assert.match(button, /\s:why="[^"]+"/)
  assert.doesNotMatch(source, /<span\s+[^>]*:title="[^"]+"\s*>\s*<Btn\b/)
}
