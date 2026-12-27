import test from 'node:test'
import assert from 'node:assert/strict'
import { merge, plain, publish } from './skill-package.ts'

const none = { schemaVersion: 1, vocabularyRevision: 1, confirmed: true, items: [] }
const manifest = '---\nname: check-stock\ndescription: 核对库存\n---\n只核对已登记资料。'
test('T45 · 资源文件原样传递，只有一层核准的文本资料进入执行上下文', () => {
  const v1 = merge(
    null,
    manifest,
    none,
    [
      { name: 'assets/template/t.txt', text: '不可进入' },
      { name: 'references/list.csv', text: '可读' },
      { name: 'assets/icon.txt', encoding: 'base64', data: 'b2s=' },
    ],
    [],
  )
  assert.equal(publish(v1).context, '只核对已登记资料。\n\nreferences/list.csv\n可读')
  const v2 = merge(
    v1,
    manifest,
    none,
    [{ name: 'references/next.md', text: '范围变化' }],
    ['references/list.csv'],
  )
  assert.equal(publish(v2).context, '只核对已登记资料。\n\nreferences/next.md\n范围变化')
  assert.equal(publish(v1).context.includes('可读'), true)
  assert.throws(() => merge(v1, manifest, none, [{ name: 'assets', text: '覆盖目录' }], []))
  assert.throws(() => merge(v1, manifest, none, [{ name: 'References/LIST.CSV', text: '重名' }], []))
  assert.throws(() =>
    merge(v1, manifest, none, [{ name: 'references/list.csv', text: '冲突' }], ['references/list.csv']),
  )
  assert.throws(() => merge(v1, manifest, none, [], ['不存在']))
  assert.throws(() => merge(v1, manifest, none, [{ name: '../a', text: '越界' }], []))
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
      none,
      [{ name: 'file', encoding: 'base64', data: Buffer.from(sample).toString('base64') }],
      [],
    ),
  )
  assert.throws(() => merge(null, manifest, none, [{ name: 'file', encoding: 'base64', data: 'AA' }], []))
})

test('T61 显式空清单可发布，未确认只暂存，配套文件不得替换清单', () => {
  const one = merge(null, manifest, none, [], [])
  assert.deepEqual(one.requirements, none)
  assert.throws(() => merge(null, manifest, undefined, [], []))
  assert.throws(() => merge(null, manifest, none, [{ name: 'mira-requirements.JSON', text: '{}' }], []))
  const pending = merge(one, manifest, { ...none, confirmed: false }, [], [])
  assert.throws(() => publish(pending), /SKILL_REQUIREMENTS_INCOMPLETE/)
  assert.equal(publish(one).context, '只核对已登记资料。')
})

import { brokenSkillLinks } from '@mira/domain/skill-links'
import { validateSkillFiles } from './skill-package.ts'

test('T66 · references are resolved relative to each selected document without treating examples as live links', () => {
  const pending = { ...none, confirmed: false }
  const docs = [
    { name: 'examples/normal.md', text: '[核验](../references/门店%20库存.md)\n`[示例](./不存在.txt)`' },
    { name: 'references/门店 库存.md', text: '只读信息' },
  ]
  const entry = manifest + '\n[示例](examples/normal.md)'
  const initial = merge(null, entry, pending, docs, [])
  assert.deepEqual(brokenSkillLinks(entry, docs), [])
  assert.equal(validateSkillFiles(initial).slug, 'check-stock')
  assert.throws(() => publish(initial), /SKILL_REQUIREMENTS_INCOMPLETE/)
  const partial = merge(initial, entry, pending, [], [docs[1].name])
  assert.deepEqual(brokenSkillLinks(entry, partial.files as typeof docs), [docs[1].name])
  assert.equal(initial.files.length, 2)
  assert.throws(() => validateSkillFiles(merge(initial, '缺少文件头', pending, [], [])))
})
