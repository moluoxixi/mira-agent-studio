import test from 'node:test'
import assert from 'node:assert/strict'
import { actionPolicy, checkedPolicy } from '@mira/contracts/tool-policy'
import { write } from './approval.ts'
test('T58 名称或只读提示不能降低已核业务后果', () => {
  for (const action of ['stock.submit', 'stock.cancel', 'procurement.fulfill']) {
    const policy = actionPolicy(action, 3)
    assert.ok(write({ action }))
    assert.ok(policy.enterprise && policy.intent && policy.lookup && policy.reviews === 2)
    for (const change of [
      { reviews: 1 as const },
      { intent: false },
      { enterprise: false },
      { lookup: false },
      { effect: 'read' as const },
    ])
      assert.equal(checkedPolicy({ ...policy, ...change }), false)
  }
  assert.equal(write({ action: 'stock.read' }), false)
  assert.equal(write({ action: 'unknown' }), true)
  assert.throws(() => actionPolicy('unknown'))
})
