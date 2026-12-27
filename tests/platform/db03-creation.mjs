import { allow, journey } from './db03-journey.mjs'
/** @import { CreationCommands } from '@mira/contracts/creation' */

export const creation = '/api/v1/creation/'
export const creationGrant = { id: 'inference', version: 1, purpose: 'creation', target: 'sales' }
export const authoring = { agentId: 'clerk', draftId: 'first' }
/** @satisfies {CreationCommands['start']} */
export const begin = {
  kind: 'agent',
  creationId: 'creation',
  requestId: 'begin',
  draft: { ...authoring, revision: 0 },
  goal: '只汇总当天入库记录',
  forbidden: '禁止发货',
}
export const advice = { title: '入库记录员', prompt: '按当天的记录汇总数量' }
/** @satisfies {CreationCommands['generate']} */
export const prepare = {
  step: 'prepare',
  creationId: begin.creationId,
  requestId: 'prepare',
  expectedRevision: 1,
  modelId: 'basic',
  modelVersion: 1,
}
/** @satisfies {CreationCommands['generate']} */
export const deliver = {
  creationId: begin.creationId,
  requestId: 'deliver',
  step: 'send',
  expectedRevision: 2,
  batch: 2,
}
/** @satisfies {CreationCommands['accept']} */
export const accept = {
  creationId: begin.creationId,
  requestId: 'title',
  expectedRevision: 3,
  batch: 2,
  draftRevision: 0,
  accepted: ['title'],
  rejected: [],
}
/**
 * @param {import('node:test').TestContext} t
 * @param {{ grant?: boolean, budgetE8?: number }} [options]
 */
export async function creationFixture(t, { grant = true, budgetE8 } = {}) {
  const { f, provider } = await journey(t, {
    capabilities: ['creation'],
    setup(fixture) {
      for (const actor of ['admin', 'reader'])
        allow(fixture, actor, 'creation', 'start read revise cancel generate accept')
      allow(fixture, 'reader', 'agents', 'draft save')
      fixture.config.tenants[1].members[0].permissions.push('creation.read', 'agents.save', 'agents.draft')
      if (budgetE8 !== undefined) fixture.config.tenants[0].budgetE8 = budgetE8
    },
  })
  provider.state.response = JSON.stringify(advice)
  const grantCreation = () =>
    f.ok('/api/v1/connections/grant', {
      ...creationGrant,
      requestId: 'grant-creation',
      expectedRevision: 0,
      expiresMs: Date.now() + 3600000,
    })
  if (grant) await grantCreation()
  const read = (creationId = begin.creationId) => f.ok(creation + 'read', { creationId })
  return { f, provider, read, grantCreation }
}
