import test from 'node:test'
import assert from 'node:assert/strict'
import { merge, plain, publish } from './skill-package.ts'

const manifest = '---\nname: check-stock\ndescription: 核对库存\n---\n只核对已登记资料。'
test('T45 · 资源文件原样传递，只有一层核准的文本资料进入执行上下文', () => {
  const v1 = merge(
    null,
    manifest,
    [
      { name: 'assets/template/t.txt', text: '不可进入' },
      { name: 'references/list.csv', text: '可读' },
      { name: 'assets/icon.txt', encoding: 'base64', data: 'b2s=' },
    ],
    [],
  )
  assert.equal(publish(v1).context, '只核对已登记资料。\n\nreferences/list.csv\n可读')
  const v2 = merge(v1, manifest, [{ name: 'references/next.md', text: '范围变化' }], ['references/list.csv'])
  assert.equal(publish(v2).context, '只核对已登记资料。\n\nreferences/next.md\n范围变化')
  assert.equal(publish(v1).context.includes('可读'), true)
  assert.throws(() => merge(v1, manifest, [{ name: 'assets', text: '覆盖目录' }], []))
  assert.throws(() => merge(v1, manifest, [{ name: 'References/LIST.CSV', text: '重名' }], []))
  assert.throws(() =>
    merge(v1, manifest, [{ name: 'references/list.csv', text: '冲突' }], ['references/list.csv']),
  )
  assert.throws(() => merge(v1, manifest, [], ['不存在']))
  assert.throws(() => merge(v1, manifest, [{ name: '../a', text: '越界' }], []))
  assert.throws(() =>
    publish({
      ...v1,
      manifest: manifest.replace('description: 核对库存', 'description: &ref 核对库存\nextra: *ref'),
    }),
  )
})

test('T45 · 文本与二进制资源阻止无效字符、凭证样本和过长输入', () => {
  const sample = 'api_key=' + 'x'.repeat(16)
  assert.throws(() => plain(sample, 1024))
  assert.throws(() => plain('\ud800', 10))
  assert.throws(() => plain('a'.repeat(5), 4))
  assert.equal(plain('一🍃', 3), '一🍃')
  assert.throws(() =>
    merge(
      null,
      manifest,
      [{ name: 'file', encoding: 'base64', data: Buffer.from(sample).toString('base64') }],
      [],
    ),
  )
  assert.throws(() => merge(null, manifest, [{ name: 'file', encoding: 'base64', data: 'AA' }], []))
})
