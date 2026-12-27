import assert from 'node:assert/strict'
import { onboard, form, publishInput } from '../authorization/onboarding.mjs'
import { random } from '../authorization/support.mjs'
import { workflow, allow, releasePermissions, saveDraft, agents } from './db03-journey.mjs'
import { modelServer } from './db03-model-helper.mjs'
import { creation, authoring, begin } from './db03-creation.mjs'

export const request = creation + 'requestDependency'
export const resume = creation + 'resume'
export const requirements = {
  schemaVersion: 1,
  vocabularyRevision: 1,
  confirmed: true,
  items: [
    {
      id: 'stock',
      version: 1,
      action: 'stock.read',
      effect: 'read',
      object: '库存',
      grain: '门店商品',
      scope: 'current',
      freshnessSeconds: 0,
      count: 2,
      required: true,
      allowManual: false,
      inputs: [{ name: 'store', source: 'user' }],
      outputs: [
        { name: 'sku', unit: '编码', meaning: '商品编码' },
        { name: 'available', unit: '件', meaning: '可用量' },
      ],
      forbidden: ['stock.submit'],
    },
  ],
}
export async function handoff(t, backend, extra = 'skill') {
  const fixture = await onboard(t, {
    backend,
    business: true,
    capabilities: [...workflow, 'creation', 'capabilities', 'catalog'],
    async setup(f) {
      releasePermissions(f)
      await modelServer(t, f)
      allow(f, 'admin', 'creation', 'start read revise cancel match plan')
      allow(f, 'admin', 'capabilities', 'search')
      for (const actor of ['admin', 'reader', 'reviewer']) {
        allow(f, actor, 'creation', 'resume requestDependency')
        allow(f, actor, 'capabilities', 'describe')
      }
      allow(f, 'reader', 'creation', 'read')
      allow(f, 'reader', 'onboarding', 'verifyTools')
      allow(f, 'reader', 'enterprise', 'tools.manage')
    },
  })
  const { f, ok } = fixture
  const creationId = begin.creationId
  const draft = { ...saveDraft, config: { tools: [], skills: [], prompt: '原稿保密信息 STORE-552' } }
  await f.ok('/api/action', draft)
  await f.ok(creation + 'start', {
    ...begin,
    draft: { ...authoring, revision: 1 },
    goal: 'PRIVATE-GOAL 仅供本人检查销售',
  })
  const plan = await f.ok(creation + 'match', {
    creationId,
    requestId: random(),
    expectedRevision: 1,
    query: '门店库存',
    maxCostE8: 100,
    requirements,
    needs: [{ requirementId: 'stock', expectedKind: extra, title: '补货计划' }],
  })
  const key = { creationId, planId: plan.planId }
  const queue = () => f.ok(resume, key)
  const batch = await queue()
  assert.deepEqual(batch.gaps.map((row) => row.expectedKind).sort(), [extra, 'tool'])
  const issue = (kind, assignee = kind === 'skill' ? 'admin' : 'reader') => ({
    ...key,
    requestId: random(),
    step: 'assign',
    requirementId: 'stock',
    kind,
    assignee,
    expectedRevision: batch.revision,
    requirementRevision: batch.requirementRevision,
  })
  const assign = (...args) => f.ok(request, issue(...args))
  const read = (ticket, actor = 'admin') => f.ok(resume, { dependencyId: ticket.dependencyId }, actor)
  const update = (ticket, step, more = {}) => ({
    requestId: random(),
    step,
    dependencyId: ticket.dependencyId,
    expectedRevision: ticket.revision,
    ...more,
  })
  const confirm = async (ticket) => {
    const check = await read(ticket)
    assert.equal(check.check, 'confirmed', JSON.stringify(check))
    return update(ticket, 'accept', { previewDigest: check.result.previewDigest })
  }
  const tool = async () => {
    const result = await ok('publishService', publishInput(await ok('verifyTools', form())))
    const entry = result.tools[0]
    return {
      kind: 'tool',
      serviceId: result.serviceId,
      serviceVersion: result.version,
      id: entry.name,
      version: entry.toolVersion,
    }
  }
  /** @returns {Promise<import('@mira/contracts/dependencies').DependencyRef>} */
  const skill = async (terms = requirements, expectedRevision = 0) => {
    const id = 'reorder'
    const content = {
      id,
      title: '补货计划',
      manifest: '---\nname: reorder\ndescription: 计算建议\n---\n生成建议。\n',
      files: [],
      deleted: [],
      requirements: terms,
      requestId: random(),
      expectedRevision,
    }
    const { revision } = await f.ok('/api/v1/skills/save', content)
    const { version } = await f.ok('/api/v1/skills/publish', {
      id,
      expectedRevision: revision,
      requestId: random(),
    })
    return { kind: 'skill', id, version }
  }
  const original = () => f.ok(agents + 'draft', authoring)
  return { ...fixture, plan, key, queue, issue, assign, read, update, confirm, tool, skill, original, draft }
}
