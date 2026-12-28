import assert from 'node:assert/strict'
import { db03Fixture } from './db03-fixture.mjs'
import { businessPermissions, modelServer, prepareModel } from './db03-model-helper.mjs'

export const agents = '/api/v1/agents/'
export const agentId = 'clerk'
export const workflow = ['content', 'model', 'runtime', 'release']
/** @satisfies {import('@mira/contracts/agent-studio').AgentConfiguration} */
export const baseConfig = {
  execution: 'answer',
  delivery: 'whole',
  environmentId: 'stock',
  model: { id: 'basic', version: 1 },
  prompt: '你是仓储复核员。',
  tools: [],
  skills: [],
}
export const saveDraft = {
  action: 'agent.save',
  requestId: 'save',
  agentId,
  draftId: 'first',
  expectedRevision: 0,
  title: '仓储复核员',
  config: baseConfig,
}

export function allow(f, account, prefix, permissions) {
  const user = f.config.tenants[0].members.find((member) => member.actor === account)
  user.permissions = [
    ...new Set([...user.permissions, ...permissions.split(' ').map((name) => prefix + '.' + name)]),
  ]
}

export function releasePermissions(f, requireTests = true) {
  const tenant = f.config.tenants[0]
  tenant.requireTests = requireTests
  businessPermissions(f)
  allow(
    f,
    'admin',
    'agents',
    'save delete start list draft diff samples setSamples trial submit decide publish cancel rollback withdraw resolveRoute reviewList reserve',
  )
  allow(f, 'reviewer', 'agents', 'reviewList decide')
  allow(f, 'admin', 'grants', 'issue approve revoke impact list')
  allow(f, 'reviewer', 'grants', 'approve list')
  allow(f, 'admin', 'bindings', 'accept narrow withdraw list')
  allow(f, 'admin', 'deployments', 'activate setDefault pilot stop list')
  for (const user of ['admin', 'reader']) {
    allow(f, user, 'agents', 'resolveRoute available')
    allow(f, user, 'models', 'use')
    allow(f, user, 'jobs', 'submit list read events cancel retry supply resume confirm upload download')
  }
}

export async function journey(t, options = {}) {
  const f = await db03Fixture(t, {
    backend: options.backend,
    capabilities: [...workflow, ...(options.capabilities ?? [])],
    tenants: options.tenants,
  })
  f.config.tenants[1].members[0].permissions.push('jobs.read')
  releasePermissions(f, options.requireTests)
  const provider = await modelServer(t, f)
  await options.setup?.(f)
  await f.start()
  await prepareModel(f)
  await prepareEnvironment(f)
  return { f, provider }
}

export async function prepareEnvironment(f) {
  const env = '/api/v1/environments/'
  const base = { suiteId: 'E3', expectedRevision: 1 }
  await f.ok(env + 'configure', {
    requestId: 'config',
    ...base,
    expectedRevision: 0,
    timeoutSeconds: 1200,
    saveReserveSeconds: 60,
    idleDestroySeconds: 0,
  })
  await f.ok(env + 'publish', { requestId: 'environment', ...base })
  await f.ok(env + 'bind', { requestId: 'bind', ...base, environmentId: 'stock' })
}

export async function candidate(f, options = {}) {
  const draftId = options.draftId ?? 'first'
  const id = options.agentId ?? agentId
  const selection = { agentId: id, draftId, expectedRevision: options.expectedRevision ?? 1 }
  if (!options.existing)
    await f.ok('/api/action', {
      ...saveDraft,
      draftId,
      agentId: id,
      config: options.config ?? baseConfig,
      requestId: 'save-' + draftId,
    })
  if (!options.skip) {
    const trial = await f.ok('/api/run', {
      ...selection,
      question: '复核今日库存',
      requestId: 'test-' + draftId,
    })
    assert.equal(trial.state, 'verified', '发布前试跑未通过')
  }
  const info = await f.ok(agents + 'submit', {
    ...selection,
    requestId: 'submit-' + draftId,
    reserve: options.reserve ?? false,
  })
  return { ...info, agentId: id, draftId }
}

export async function publish(f, info, options = {}) {
  const { reviewId, digest } = info
  const approve = { requestId: reviewId, reviewId, digest, expectedRevision: 1, decision: 'approved' }
  let decision = await f.ok(agents + 'decide', approve, options.reviewer ?? 'reviewer')
  if (options.second)
    decision = await f.ok(
      agents + 'decide',
      { ...approve, requestId: reviewId + '-2', expectedRevision: decision.revision },
      options.second,
    )
  return f.ok(agents + 'publish', {
    requestId: reviewId,
    reviewId,
    digest,
    expectedRevision: decision.revision,
  })
}

export async function route(f, version, options = {}) {
  const target = options.target ?? 'sales',
    targetKind = options.targetKind ?? 'space'
  const scope = targetKind === 'space' ? target : undefined
  const key = options.key ?? target + '-' + version
  const grant = await f.ok('/api/v1/grants/issue', {
    requestId: 'issue-' + key,
    expectedRevision: 0,
    agentId: options.agentId ?? agentId,
    version,
    targetKind,
    target,
    purpose: options.purpose ?? 'chat',
    fields: options.fields ?? ['text'],
    payer: options.payer ?? 'consumer',
    expiresMs: options.expiresMs ?? Date.now() + 7200000,
  })
  const { basisId, digest } = grant
  await f.ok(
    '/api/v1/grants/approve',
    { requestId: 'approve-' + key, expectedRevision: 1, basisId, digest },
    'reviewer',
  )
  const accept = await f.ok(
    '/api/v1/bindings/accept',
    {
      requestId: 'accept-' + key,
      expectedRevision: 2,
      basisId,
      fields: options.fields ?? ['text'],
    },
    options.receiver ?? 'admin',
    scope,
  )
  const opened = await f.ok(
    '/api/v1/deployments/activate',
    {
      requestId: 'activate-' + key,
      expectedRevision: accept.revision,
      basisId,
      automatic: options.automatic ?? true,
    },
    options.receiver ?? 'admin',
    scope,
  )
  return { basisId, version, revision: opened.revision, digest }
}

export async function readyRelease(f, options = {}) {
  const info = await candidate(f, options)
  const version = await publish(f, info, options)
  return route(f, version.version, options)
}

export async function openJob(f, options = {}) {
  const target = await readyRelease(f, options)
  const input = {
    agentId: options.agentId ?? agentId,
    submissionId: options.submissionId ?? 'ask',
    text: options.text ?? '复核本次库存',
    basisId: target.basisId,
    ...(options.tool ? { tool: options.tool } : {}),
  }
  return f.ok('/api/jobs', input, options.actor ?? 'admin', options.target)
}
