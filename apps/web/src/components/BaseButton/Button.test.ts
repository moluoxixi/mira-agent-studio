import assert from 'node:assert/strict'
import test from 'node:test'
import { reactive, nextTick } from 'vue'
import { visit } from '../../../tests/helpers/studio.ts'
import { compileView } from '../../../tests/helpers/vue.ts'

test('禁用原因可用键盘、悬停和触屏查看，滚动或恢复使用后关闭', async (t) => {
  const { mount, browser } = visit(t, 'agents')
  const props = reactive({ why: '选择空间后即可继续', tip: '' })
  const btn = await mount('components/ControlHint/index', props)
  assert.equal(btn.visible.value, false)
  btn.focus({ type: 'focusin' })
  assert.equal(btn.visible.value, true)
  btn.pointer(true)
  btn.focus({ type: 'focusout' })
  assert.equal(btn.visible.value, true)
  btn.pointer(false)
  assert.equal(btn.visible.value, false)
  btn.focus({ type: 'focusin' })
  browser.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }))
  assert.equal(btn.visible.value, false)
  btn.show()
  assert.equal(btn.visible.value, true)
  browser.dispatchEvent(new Event('scroll'))
  assert.equal(btn.visible.value, false)
  btn.show()
  props.why = ''
  await nextTick()
  assert.equal(btn.visible.value, false)
  const { source } = compileView('components/ControlHint/index.vue')
  assert.match(source, /@click="why && show\(\)"/)
  assert.match(source, /:tabindex="why \? 0 : undefined"/)
  assert.match(source, /:aria-describedby="why \? id :/)
  assert.match(source, /:role="why \? 'group' : undefined"/)
  assert.match(source, /:aria-labelledby="why \? .*targetId/)
  assert.match(source, /role="tooltip"/)
  for (const control of ['BaseButton', 'BaseSelect']) {
    const view = compileView('components/' + control + '/index.vue').source
    assert.match(view, /<ControlHint :why="why"/)
    assert.match(view, /:disabled="!!why"/)
    assert.doesNotMatch(view, /:aria-label="why \|\| tip"/)
  }
})
test('普通提示仅对键盘聚焦展示，鼠标单击后的焦点不残留提示', async (t) => {
  const { mount, browser } = visit(t, 'agents')
  const btn = await mount('components/ControlHint/index', { tip: '打开详情' })
  btn.focus({ type: 'focusin', target: { matches: () => false } })
  assert.equal(btn.visible.value, false)
  btn.focus({ type: 'focusin', target: { matches: (selector: string) => selector === ':focus-visible' } })
  assert.equal(btn.visible.value, true)
  browser.dispatchEvent(new Event('resize'))
  assert.equal(btn.visible.value, false)
})
