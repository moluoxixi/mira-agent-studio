import test from 'node:test'
import assert from 'node:assert/strict'
import { draftDifferences, newConfig, runReason, sampleIssue } from './studio.ts'

const options = {
  models: [{ id: 'chat', version: 2, preferred: true }],
  environments: [{ environmentId: 'fast', suiteId: 'E3', preferred: true, revision: 1 }],
}
test('新稿用可配置的默认版本，现有稿修改和撤权后都不能沿用试跑证据', () => {
  const draft = { title: '仓储', revision: 1, config: { ...newConfig(options), prompt: '复核' } }
  assert.deepEqual(draft.config.model, { id: 'chat', version: 2 })
  assert.equal(runReason(draft, options, false), '')
  assert.match(runReason(draft, options, true), /先保存/)
  assert.match(runReason(draft, { ...options, models: [] }, false), /模型/)
  assert.equal(newConfig({ ...options, environments: [] }).environmentId, undefined)
  assert.deepEqual(
    draftDifferences(
      draft,
      { ...draft, title: '新名称', config: { ...draft.config, delivery: 'stream' } },
      String,
    ).map((row) => row.name),
    ['名称', '回答方式'],
  )
  assert.match(sampleIssue([{ id: 'abc', question: ' ', contains: '核对' }]), /问题/)
})

import {
  actionRevision,
  pilotBaseline,
  pilotMembers,
  untilIssue,
  payerLabel,
  sponsorIssue,
  sponsorshipAction,
  fieldLabels,
} from './sharing.ts'
import type { AgentDeployment } from '@mira/contracts/platform'

test('切换默认、开试点和停发各自使用对应修订，试点不能绕过付款或字段的差异', () => {
  const target: AgentDeployment = {
    agentId: 'shop',
    version: 2,
    revision: 4,
    basisId: 'b',
    targetKind: 'space',
    target: 'store',
    purpose: 'chat',
    state: 'active',
    fields: ['text', 'files'],
    expiresMs: 1000,
    title: '门店',
    payer: 'consumer',
    defaultRevision: 2,
    pilotRevision: 1,
    automatic: true,
  }
  const base: AgentDeployment = {
    ...target,
    version: 1,
    basisId: 'a',
    default: true,
    fields: ['files', 'text'],
  }
  assert.equal(actionRevision('setDefault', target), 2)
  assert.equal(actionRevision('pilot', target), 1)
  assert.equal(actionRevision('stop', target), 4)
  assert.equal(pilotBaseline(target, [base], 100)?.version, 1)
  const pilot: AgentDeployment = {
    ...target,
    payer: 'sponsor',
    sponsorSpace: 'finance',
    sponsorship: 'approved',
  }
  const funded: AgentDeployment = {
    ...base,
    payer: 'sponsor',
    sponsorSpace: 'finance',
    sponsorship: 'approved',
  }
  assert.equal(pilotBaseline(pilot, [funded], 100)?.basisId, base.basisId)
  assert.equal(pilotBaseline(pilot, [{ ...funded, sponsorSpace: 'other' }], 100), undefined)
  assert.equal(pilotBaseline(pilot, [{ ...funded, sponsorship: 'revoked' }], 100), undefined)
  assert.equal(pilotBaseline({ ...pilot, sponsorship: 'pending' }, [funded], 100), undefined)
  assert.equal(pilotBaseline({ ...pilot, fields: ['text', 'deliver'] }, [funded], 100), undefined)
  assert.match(payerLabel(funded), /finance/)
  assert.match(fieldLabels.deliver, /收件/)
  assert.equal(sponsorshipAction(funded, 'finance'), 'unsponsor')
  assert.equal(
    sponsorshipAction({ ...funded, sponsorship: 'pending', state: 'approved' }, 'finance'),
    'sponsor',
  )
  assert.equal(
    sponsorshipAction({ ...funded, sponsorship: 'pending', state: 'pending' }, 'finance'),
    undefined,
  )
  assert.equal(sponsorshipAction({ ...funded, sponsorship: 'revoked' }, 'finance'), undefined)
  assert.equal(sponsorshipAction(funded, 'other'), undefined)
  assert.ok(sponsorIssue('finance', 'finance', 'space', 'store'))
  assert.ok(sponsorIssue('store', 'finance', 'space', 'store'))
  assert.equal(sponsorIssue('staff01', 'finance', 'member', 'staff01'), '')
  for (const changed of [
    { payer: 'source' as const },
    { state: 'stopped' as const },
    { version: 2 },
    { fields: ['text'] as AgentDeployment['fields'] },
    { expiresMs: 99 },
    { automatic: false },
  ]) {
    assert.equal(pilotBaseline(target, [{ ...base, ...changed }], 100), undefined)
  }
  assert.deepEqual(pilotMembers('A, B\nowner，C'), ['A', 'B', 'owner', 'C'])
  assert.equal(pilotMembers('A A'), undefined)
  assert.equal(pilotMembers('a/b'), undefined)
  assert.equal(pilotMembers(''), undefined)
  assert.equal(pilotMembers(Array.from({ length: 101 }, (_, i) => String(i)).join(' ')), undefined)
  assert.ok(untilIssue(0, 200, 100))
  assert.ok(untilIssue(201, 200, 100))
  assert.equal(untilIssue(200, 200, 100), '')
})

test('冲突比较同时显示本地和服务器内容，包括同一委托的回执范围', () => {
  const child = { agentId: 'check', basisId: 'b', version: 2, required: true }
  const first = { title: '新名称', revision: 1, config: { collaborators: [child], prompt: '收件' } }
  const changed = {
    title: '原名称',
    revision: 2,
    config: { collaborators: [{ ...child, inventory: true }], tools: [] },
  }
  const changes = draftDifferences(first, changed, String)
  assert.deepEqual(
    changes.map((x) => x.name),
    ['名称', '角色指令', '协作助手'],
  )
  assert.equal(changes[1].mine, '收件')
  assert.equal(changes[1].saved, '未设置')
  assert.match(changes[2].saved, /库存回执/)
  assert.doesNotMatch(changes[2].mine, /库存回执/)
})
