import assert from 'node:assert/strict'
import test from 'node:test'
import { isUpgradeKey, isUpgradeResult } from './upgrades.ts'

test('升级只能指定来源、原版和替换目标，不接受调用方提供的配置或授权', () => {
  const key = {
    agentId: 'shelf',
    version: 2,
    eventId: '1'.repeat(64),
    sourceId: '2'.repeat(64),
    targetId: '3'.repeat(64),
    stamp: '4'.repeat(64),
  }
  assert.ok(isUpgradeKey(key))
  for (const change of [
    { version: 0 },
    { version: 1.5 },
    { eventId: 'public-name' },
    { targetId: 'stock' },
    { stamp: null },
    { config: {} },
    { canBind: true },
  ])
    assert.equal(isUpgradeKey({ ...key, ...change }), false)
})
test('拒绝和冲突只返回批次、位置和状态，成功必须能定位原版及确切稿号', () => {
  const ticket = { batchId: 'batch', slot: 0 }
  const draft = { ...ticket, phase: 'created', draftId: 'draft', revision: 1, agentId: 'shelf', version: 2 }
  assert.ok(isUpgradeResult(draft))
  for (const phase of ['denied', 'conflict', 'review']) {
    assert.ok(isUpgradeResult({ ...ticket, phase }))
    assert.equal(isUpgradeResult({ ...ticket, phase, agentId: 'private' }), false)
    assert.equal(isUpgradeResult({ ...draft, phase }), false)
  }
  for (const change of [
    { slot: -1 },
    { slot: 20 },
    { slot: '0' },
    { revision: 0 },
    { version: 0 },
    { draftId: '' },
    { agentId: null },
    { phase: 'pending' },
  ])
    assert.equal(isUpgradeResult({ ...draft, ...change }), false)
})
