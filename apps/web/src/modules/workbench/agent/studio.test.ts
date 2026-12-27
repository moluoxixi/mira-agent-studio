import test from 'node:test'
import assert from 'node:assert/strict'
import { draftDifferences, newConfig, runReason, sampleIssue } from './studio.ts'
import { compareDrafts, listStudio, saveDraft } from './client.ts'

test('T50 只读取当前页签，跨页比较携带两份确切稿号，共享选择只接收有效版', async (t) => {
  const path = '/api/v1/agents/'
  const draft = {
    agentId: 'a',
    draftId: 'd41',
    title: '盘点',
    sourceVersion: null,
    revision: 1,
    changedMs: 1,
  }
  const active = { kind: 'versions', state: 'active' } as const
  const release = { agentId: 'a', title: '盘点', reviewId: 'r', version: 1, publishedMs: 1, state: 'active' }
  const calls: unknown[] = []
  const replies = [
    { kind: 'drafts', items: [draft], nextPageToken: 'last' },
    { kind: 'drafts', items: [{ ...draft, draftId: 'd01' }] },
    { changed: ['prompt'] },
    { kind: 'versions', items: [release] },
    { kind: 'versions', items: [{ ...release, state: 'withdrawn' }] },
    { kind: 'drafts', items: [draft] },
    { drafts: [draft], versions: [] },
  ]
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push([url, JSON.parse(String(init.body))])
    return Response.json(replies.shift())
  })
  const first = await listStudio({ kind: 'drafts' })
  assert.ok(first.kind === 'drafts' && first.nextPageToken)
  const last = await listStudio({ kind: 'drafts', pageToken: first.nextPageToken })
  assert.ok(last.kind === 'drafts')
  assert.deepEqual(await compareDrafts('a', first.items[0].draftId, last.items[0].draftId), ['prompt'])
  assert.deepEqual((await listStudio(active)).items, [release])
  assert.deepEqual(calls, [
    [path + 'list', { kind: 'drafts' }],
    [path + 'list', { kind: 'drafts', pageToken: 'last' }],
    [path + 'diff', { agentId: 'a', before: 'd41', after: 'd01' }],
    [path + 'list', active],
  ])
  await assert.rejects(listStudio(active), /回执/)
  await assert.rejects(listStudio(active), /回执/)
  await assert.rejects(listStudio({ kind: 'drafts' }), /回执/)
  await assert.rejects(listStudio({ kind: 'drafts', pageSize: -1 }), /首页/)
  assert.equal(calls.length, 7)
})

test('T50 原稿保存使用原请求号和预期修订，拒绝过期回执和冲突后的自动重发', async (t) => {
  const key = { agentId: 'a', draftId: 'd', expectedRevision: 2, requestId: 'edit' }
  const draft = { title: '盘点', config: { tools: [] }, revision: 2 }
  const mock = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/action')
    assert.deepEqual(JSON.parse(String(init.body)), {
      action: 'agent.save',
      ...key,
      title: '盘点',
      config: { tools: [] },
    })
    return Response.json({ agentId: 'a', draftId: 'd', revision: 3, digest: 'a'.repeat(64) })
  })
  assert.equal(await saveDraft(key, draft), 3)
  await assert.rejects(saveDraft(key, { ...draft, revision: 1 }), /修订不一致/)
  mock.mock.mockImplementationOnce(async () =>
    Response.json({ agentId: 'a', draftId: 'd', revision: 2, digest: 'a'.repeat(64) }),
  )
  await assert.rejects(saveDraft(key, draft), /回执/)
  mock.mock.mockImplementationOnce(async () => Response.json({ code: 'REVISION_CONFLICT' }, { status: 409 }))
  await assert.rejects(saveDraft(key, draft), { status: 409, code: 'REVISION_CONFLICT' })
  assert.equal(mock.mock.calls.length, 3)
})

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
  const first = {
    title: '新名称',
    revision: 1,
    config: { tools: [], collaborators: [child], prompt: '收件' },
  }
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

import type { AgentBrief } from '@mira/contracts/agent-brief'
import { isBrief, retainedLimits, restrictedActions } from '@mira/contracts/agent-brief'
import { answerBrief, mergeBrief } from './studio.ts'

test('T68 原稿比较时保留新禁令与本地答复，交付确认和未解决问题分别阻止试跑', () => {
  const forbidden = retainedLimits('禁止下单', '', '只看两店，禁止下单。禁止发货')
  assert.equal(forbidden, '禁止下单\n禁止发货')
  assert.equal(
    retainedLimits('', '', '查销量但拒绝下单，试算后不自动采购，请勿出库'),
    '拒绝下单\n不自动采购\n勿出库',
  )
  assert.ok(!restrictedActions('先查库存但不要下单').includes('stock.read'))
  const brief: AgentBrief = {
    source: { creationId: 'first', batch: 2 },
    instructions: '只列出建议。',
    questions: ['时区？'],
    schedule: 'pending',
    forbidden,
    restrictions: restrictedActions(forbidden),
  }
  const draft = { title: '测试', revision: 1, config: { ...newConfig(options), prompt: '核对库存', brief } }
  assert.match(runReason(draft, options, false), /待确认/)
  assert.ok(!isBrief({ ...brief, recipient: { actor: 'node', epoch: 0 } }))
  assert.ok(!isBrief({ ...brief, restrictions: [] }))
  assert.ok(!isBrief({ ...brief, schedule: 'daily' }))
  assert.equal(answerBrief(brief, '时区？', '  '), false)
  assert.equal(answerBrief(brief, '时区？', 'x'.repeat(2000)), false)
  assert.equal(answerBrief(brief, '时区？', '北京时间'), true)
  assert.match(runReason(draft, options, false), /手动/)
  brief.schedule = 'manual'
  assert.equal(runReason(draft, options, false), '')
  const remote: AgentBrief = {
    ...brief,
    instructions: '他人修订',
    source: { creationId: 'later', batch: 4 },
    questions: ['哪两店？'],
    recipient: { actor: 'reader', epoch: 1 },
  }
  const changes = draftDifferences(draft, { ...draft, config: { ...draft.config, brief: remote } }, String)
  assert.deepEqual(
    changes.map((row) => row.name),
    ['创建来源', '交付说明', '预期读者', '待确认问题'],
  )
  const retained = mergeBrief(brief, remote)
  assert.match(retained.instructions, /北京时间/)
  assert.equal(retained.source.creationId, 'later')
  assert.deepEqual(retained.questions, ['哪两店？'])
  assert.equal(retained.recipient, undefined)
})
