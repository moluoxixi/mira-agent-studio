import assert from 'node:assert/strict'
import test from 'node:test'
import { matchingGrant } from './grants.ts'
test('T04 连接授权按连接版本、用途、空间及绑定助手独立更新', () => {
  const entry = {
    id: 'lookup',
    version: 2,
    purpose: 'quality',
    target: 'sales',
    agentId: '',
    revision: 3,
    expiresMs: 1000,
    state: 'active',
  }
  for (const change of [
    { id: 'x' },
    { version: 1 },
    { agentId: 'a' },
    { purpose: 'trial' },
    { target: 'north' },
  ])
    assert.equal(matchingGrant([entry], { ...entry, ...change }), undefined)
  assert.equal(matchingGrant([entry], entry)?.revision, 3)
})
