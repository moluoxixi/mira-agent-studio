import type { SkillRequirements } from '@mira/contracts/skills'
import test from 'node:test'
import assert from 'node:assert/strict'
import { openSkillPackage } from './skillPackage.ts'
import { changes, packSnapshot } from './platformFiles.ts'

const none: SkillRequirements = { schemaVersion: 1, vocabularyRevision: 1, confirmed: true, items: [] }
const manifest = '---\nname: stock\ndescription: 数量复核\n---\n核对台账\n'
const original = [
  { name: 'references/check.md', text: '步骤一' },
  { name: 'assets/old.csv', text: 'one,two' },
]
test('T06 | 仅提交变更和显式删除，保留未改文件，导出内容逐字节往返', () => {
  const changed = [original[0], { name: 'assets/templates/new.csv', text: '甲,乙\r\n' }]
  assert.deepEqual(changes(original, changed), { files: [changed[1]], deleted: ['assets/old.csv'] })
  assert.throws(() => changes(original, [...changed, { name: '../bad.txt', text: '无效' }]))
  assert.throws(() => changes(original, [...changed, { name: 'ASSETS/templates/new.csv', text: '重名' }]))
  const loaded = openSkillPackage(packSnapshot({ manifest, requirements: none, files: changed }))
  assert.equal(loaded.manifest, manifest)
  assert.deepEqual(
    [...(loaded.files || []), ...(loaded.packageFiles || [])].sort((a, b) => a.name.localeCompare(b.name)),
    [changed[1], changed[0]],
  )
})

test('T61 整包往返保留已核业务版和限定系统，重复或缺少受信声明不能冒充无依赖', () => {
  const constraints = {
    ...none,
    items: [
      {
        id: 'available',
        version: 2,
        action: 'stock.read',
        effect: 'read',
        object: '库存',
        grain: '门店商品',
        scope: 'current',
        freshnessSeconds: 600,
        count: 1,
        required: true,
        allowManual: false,
        inputs: [{ name: 'store', source: 'user' }],
        outputs: [{ name: 'available', unit: '件', meaning: '可用量' }],
        forbidden: ['stock.submit'],
        requiredSource: { installation: 'east', serviceId: 'branches' },
      },
    ],
  } satisfies SkillRequirements
  const loaded = openSkillPackage(packSnapshot({ manifest, requirements: constraints, files: original }))
  assert.deepEqual(loaded.requirements, constraints)
  assert.equal(loaded.ignored, 0)
  assert.throws(() =>
    packSnapshot({
      manifest,
      requirements: constraints,
      files: [{ name: 'MIRA-REQUIREMENTS.json', text: '{}' }],
    }),
  )
  assert.throws(() => packSnapshot({ manifest, requirements: { ...none, confirmed: false }, files: [] }))
})

import { skillSelectionIssue } from './platformFiles.ts'
import type { SkillFileSuggestion } from '@mira/contracts/creation'

test('T66 逐文件核验关联、重命名和路径折叠，不改写手工主文件或原树', () => {
  const beforeDigest = 'a'.repeat(64)
  const snapshot = { manifest: manifest + '[复核](references/check.md)', requirements: none, files: original }
  const before = structuredClone(snapshot)
  const suggestions: SkillFileSuggestion[] = [
    { path: 'references/new.md', action: 'rename', from: 'references/check.md', beforeDigest },
    { path: 'SKILL.md', action: 'replace', text: manifest + '[复核](references/new.md)', beforeDigest },
    { path: 'examples/one.md', action: 'add', text: '[示例](../tests/expected.txt)' },
    { path: 'tests/expected.txt', action: 'add', text: '缺字段时不下单' },
    { path: 'references/Check.md', action: 'add', text: '冲突版本' },
  ]
  const issue = (...paths: string[]) => skillSelectionIssue(snapshot, suggestions, paths)
  assert.match(issue('references/new.md'), /references\/check.md/)
  assert.match(issue('SKILL.md'), /references\/new.md/)
  assert.equal(issue('references/new.md', 'SKILL.md'), '')
  assert.match(issue('examples/one.md'), /tests\/expected.txt/)
  assert.equal(issue('examples/one.md', 'tests/expected.txt'), '')
  assert.ok(issue('references/Check.md'))
  assert.ok(issue('references/unknown'))
  assert.ok(issue('tests/expected.txt', 'tests/expected.txt'))
  assert.deepEqual(snapshot, before)
})
