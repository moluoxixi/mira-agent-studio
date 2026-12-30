import assert from 'node:assert/strict'
import test from 'node:test'
import { createSSRApp, h, reactive } from 'vue'
import { setup } from '@css-render/vue3-ssr'
import { renderToString } from 'vue/server-renderer'
import { visit } from '../../helpers/studio.ts'

test('下拉框保留数字零与空选项，重选或禁用期间不提交变更', async (t) => {
  const { mount } = visit(t, 'runs')
  const props = reactive({
    options: { '': '全部', running: '执行中' },
    value: '' as string | number,
    why: '',
  })
  const changes: (string | number)[] = []
  const select = await mount<[string, string | number]>(
    'components/BaseSelect/index',
    props,
    (event, value) => {
      assert.equal(event, 'update:value')
      changes.push(value)
      props.value = value
    },
  )
  assert.deepEqual(select.items.value, [
    { value: '', label: '全部' },
    { value: 'running', label: '执行中' },
  ])
  select.select('')
  select.select('running')
  select.select('')
  select.select(0)
  select.select(0)
  props.why = '正在刷新，请稍候'
  select.select('running')
  assert.deepEqual(changes, ['running', '', 0])
})

test('实际渲染的常规控件保留提交类型、必填校验、数字边界和目录选择', async (t) => {
  const { imports, read } = visit(t, 'runs')
  imports['naive-ui'] = await import('naive-ui')
  const component = (name: string) => read('components/' + name + '/index.vue', true).default
  imports['components/ControlHint/index.vue'] = { default: component('ControlHint') }
  const Btn = component('BaseButton')
  const Select = component('BaseSelect')
  const NumberField = component('BaseNumber')
  const FilePicker = component('FilePicker')
  const app = createSSRApp({
    render: () =>
      h('form', [
        h(Btn, { attrType: 'submit', why: '请填完必填项' }, () => '保存'),
        h(Select, { required: true, id: 'field', value: '', options: { '': '请选择' } }),
        h(Select, { required: true, id: 'zero', value: 0, options: [{ value: 0, label: '第一项' }] }),
        h(NumberField, { modelValue: 0, min: 0, max: 20, required: true }),
        h(FilePicker, { multiple: true, directory: true }),
      ]),
  })
  setup(app)
  app.component('Btn', Btn)
  const html = await renderToString(app)
  assert.match(html, /<button[^>]*type="submit"[^>]* disabled\b/)
  assert.match(html, /<button[^>]*type="button"/)
  assert.match(html, /<input[^>]*id="field"[^>]*role="combobox"[^>]* required\b/)
  assert.match(html, /第一项/)
  assert.doesNotMatch(html, /<input[^>]*id="zero"[^>]* required\b/)
  assert.match(html, /<input[^>]*type="number"[^>]*min="0"[^>]*max="20"[^>]* required\b[^>]*value="0"/)
  assert.match(html, /<input[^>]*type="file"[^>]*hidden[^>]*multiple[^>]*webkitdirectory/)
})
