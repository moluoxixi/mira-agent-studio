import { posix } from 'node:path'
import { compileView } from './vue.ts'
import { readFileSync } from 'node:fs'
import type { TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import ts from 'typescript'
import * as vue from 'vue'
import { compileScript } from 'vue/compiler-sfc'
// Mount the real page setup, watchers and lifecycle hooks in memory. The
// renderer needs only a comment node, no DOM, network, account or files.
const noop = () => {}

import { mountSetup } from './setup.ts'
const compiled = new Map<string, string>()
function source(filename: string, withTemplate: boolean) {
  const key = withTemplate ? filename + '?render' : filename
  const old = compiled.get(key)
  if (old) return old
  let text: string
  if (filename.endsWith('.vue')) {
    const view = compileView(filename)
    text = withTemplate ? view.content : compileScript(view.descriptor, { id: filename }).content
  } else text = readFileSync(new URL('../../src/' + filename, import.meta.url), 'utf8')
  const js = ts.transpileModule(text, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ESNext,
    },
  }).outputText
  compiled.set(key, js)
  return js
}
export type Row = Record<string, any>
export function visit(t: TestContext, path: string) {
  const current = vue.ref(path)
  const studio = {
    current,
    ui: vue.reactive({ dirty: false }),
    resetNavigation: noop,
    requestedSpace: () => undefined,
  }
  const calls: Row[] = []
  const imports: Row = {
    vue,
    'router/navigation': studio,
    'composables/useUi': studio,
  }
  const browser = Object.assign(new EventTarget(), { setTimeout: noop, setInterval: noop })
  function read(filename: string, withTemplate = false) {
    const exports: Row = {}
    const load = new Function(
      'exports',
      'require',
      'document',
      'window',
      'confirm',
      'location',
      source(filename, withTemplate),
    )
    load(
      exports,
      (id: string) => {
        const resolved = id.startsWith('.') ? posix.join(posix.dirname(filename), id) : id
        const key = resolved.replace(/\.ts$/, '')
        if (key.startsWith('modules/') && key.endsWith('/api')) imports[key] ??= read(key + '.ts')
        return imports[key] || {}
      },
      new EventTarget(),
      browser,
      () => true,
      { origin: 'http://localhost' },
    )
    return exports
  }
  async function mount<Args extends unknown[] = []>(
    file: string,
    props: Row = {},
    emit: (...args: Args) => void = noop,
  ) {
    const component = read(file + '.vue').default
    const { result, unmount } = mountSetup<Row>(t, () => component.setup(props, { expose: noop, emit }))
    await setImmediate()
    return Object.assign(result, { unmount })
  }
  Object.assign(studio, read('composables/useUi.ts'))
  imports['router/lazyView'] = read('router/lazyView.ts')
  return { mount, current, calls, studio, imports, read, browser }
}

export { deferred } from './deferred.ts'
