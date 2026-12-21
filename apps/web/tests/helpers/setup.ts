import type { TestContext } from 'node:test'
import * as vue from 'vue'
const noop = () => {}
const node = () => ({})
const renderer = vue.createRenderer({
  createComment: node,
  createElement: node,
  createText: node,
  insert: noop,
  remove: noop,
  patchProp: noop,
  setText: noop,
  setElementText: noop,
  nextSibling: () => null,
  parentNode: () => null,
})

export function mountSetup<T>(t: TestContext, setup: () => T) {
  let result!: T
  const app = renderer.createApp({
    setup() {
      result = setup()
      return () => null
    },
  })
  app.mount({})
  let mounted = true
  function unmount() {
    if (mounted) app.unmount()
    mounted = false
  }
  t.after(unmount)
  return { result, unmount }
}
