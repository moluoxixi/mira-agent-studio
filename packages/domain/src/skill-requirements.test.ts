import test from 'node:test'
import assert from 'node:assert/strict'
import { isSkillRequirements, type SkillRequirement, type SkillRequirements } from '@mira/contracts/skills'
import { skillIssues, matchRequirements, type SkillEvidence } from './skill-requirements.ts'

const stock: SkillRequirement = {
  id: 'stock',
  version: 1,
  action: 'stock.read',
  effect: 'read',
  object: '库存',
  grain: '门店商品',
  scope: 'current',
  freshnessSeconds: 600,
  count: 1,
  required: true,
  allowManual: false,
  inputs: [
    { name: 'store', source: 'user' },
    { name: 'sku', source: 'context' },
  ],
  outputs: [{ name: 'available', unit: '件', meaning: '可用量' }],
  forbidden: ['stock.submit'],
}
const declaration: SkillRequirements = {
  schemaVersion: 1,
  vocabularyRevision: 1,
  confirmed: true,
  items: [stock],
}
const supply: SkillEvidence = {
  kind: 'tool',
  installation: 'east',
  serviceId: 'branches',
  action: 'stock.read',
  effect: 'read',
  object: '库存',
  grain: '门店商品',
  scope: 'sales',
  vocabularyRevision: 1,
  ageSeconds: 55,
  count: 15,
  inputs: ['store', 'sku'],
  outputs: stock.outputs,
}
test('T61 依赖清单有界，版本、来源、动作后果和每个字段都按同一格式核验', () => {
  assert.ok(isSkillRequirements(declaration))
  assert.ok(isSkillRequirements({ ...declaration, items: [] }))
  for (const invalid of [
    undefined,
    [],
    { ...declaration, model: 'untrusted' },
    { ...declaration, items: [stock, stock] },
    ...[
      { ...stock, effect: 'write' },
      { ...stock, outputs: [...stock.outputs, ...stock.outputs] },
      { ...stock, requiredSource: { installation: 'east', serviceId: 'branches', key: 'extra' } },
      { ...stock, inputs: [{ name: 'store', source: 'extern' }] },
      { ...stock, freshnessSeconds: -1 },
      { ...stock, count: 0 },
      { ...stock, action: 'unknown' },
    ].map((row) => ({ ...declaration, items: [row] })),
  ])
    assert.equal(isSkillRequirements(invalid), false)
})
test('T61 同一声明在两空间逐一匹配，计箱必须有同商品、同口径的核准换算，限定来源另成新版', () => {
  const local = matchRequirements(declaration, 'sales', { stock: supply })
  assert.deepEqual(local, [])
  const other: SkillEvidence = {
    ...supply,
    scope: 'store',
    installation: 'west',
    productId: 'apple',
    outputs: [{ name: 'available', unit: '箱', meaning: '可用量' }],
  }
  const convert = {
    field: 'available',
    from: '箱',
    to: '件',
    productId: 'apple',
    approvalId: 'review',
    revision: 1,
    numerator: 12,
    denominator: 1,
  }
  const valid = { ...other, conversions: [convert] }
  assert.deepEqual(matchRequirements(declaration, 'store', { stock: valid }), [])
  const narrow = {
    ...declaration,
    items: [{ ...stock, version: 2, requiredSource: { installation: 'east', serviceId: 'branches' } }],
  }
  assert.equal(matchRequirements(narrow, 'store', { stock: valid })[0]?.code, 'source')
  assert.deepEqual(matchRequirements(narrow, 'sales', { stock: supply }), [])
  for (const [evidence, code] of [
    [other, 'unit'],
    [{ ...other, conversions: [{ ...convert, productId: 'pear' }] }, 'unit'],
    [{ ...other, conversions: [{ ...convert, approvalId: '' }] }, 'unit'],
    [{ ...valid, ageSeconds: 601 }, 'freshness'],
    [{ ...valid, outputs: [{ ...other.outputs[0], meaning: '财务余额' }] }, 'meaning'],
    [{ ...valid, scope: 'sales' }, 'scope'],
    [{ ...valid, inputs: ['sku'] }, 'input'],
    [{ ...valid, vocabularyRevision: 2 }, 'vocabulary'],
    [{ ...valid, count: 0 }, 'count'],
  ] as const)
    assert.equal(matchRequirements(declaration, 'store', { stock: evidence })[0]?.code, code)
})
test('T61 指明必需与可选缺口、环路、禁令和实时手填冲突', () => {
  const safety = { ...stock, id: 'safety', required: false }
  assert.deepEqual(matchRequirements({ ...declaration, items: [stock, safety] }, 'sales', {}), [
    { id: 'stock', required: true, code: 'missing' },
    { id: 'safety', required: false, code: 'missing' },
  ])
  const loop: SkillRequirement = {
    ...stock,
    inputs: [{ name: 'count', source: 'requirement', requirementId: 'stock', output: 'available' }],
  }
  assert.ok(skillIssues({ ...declaration, items: [loop] }).some((row) => row.code === 'cycle'))
  const submit: SkillRequirement = {
    ...stock,
    id: 'put',
    action: 'stock.submit',
    effect: 'write',
    forbidden: [],
  }
  assert.ok(skillIssues({ ...declaration, items: [stock, submit] }).some((row) => row.code === 'forbidden'))
  const live = { ...stock, allowManual: true, freshnessSeconds: 0 }
  assert.ok(skillIssues({ ...declaration, items: [live] }).some((row) => row.code === 'manual'))
  assert.deepEqual(skillIssues({ ...declaration, confirmed: false, items: [] }), [
    { id: '', required: true, code: 'unconfirmed' },
  ])
})
