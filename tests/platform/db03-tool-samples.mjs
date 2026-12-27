import { warehouseBinding } from '@mira/contracts/tool-binding'

// Explicitly declared first-generation installation and grants of the loopback warehouse.
export const stockBinding = (name) => warehouseBinding(name, 'workbench', 'sales')

import {
  baseConfig,
  workflow,
  releasePermissions,
  allow,
  readyRelease,
  prepareEnvironment,
} from './db03-journey.mjs'
import { modelServer, prepareModel } from './db03-model-helper.mjs'
import { onboard, form, outboundForm, publishInput, bindingOf } from '../authorization/onboarding.mjs'
import { bindingKey } from '@mira/contracts/tool-binding'

/**
 * @param {import('node:test').TestContext} t
 * @param {{ writes?: boolean, backend?: 'java' | 'hono', collaboration?: boolean }} [options]
 */
export async function frozenScenario(t, { writes = false, backend, collaboration = false } = {}) {
  const observed = []
  let offline = false
  const session = await onboard(t, {
    writes,
    backend,
    second: true,
    capabilities: [...workflow, 'jobs', ...(collaboration ? ['collaboration'] : [])],
    async setup(f) {
      releasePermissions(f)
      allow(f, 'reader', 'agents', 'decide')
      await modelServer(t, f)
    },
    observe(path, body) {
      const discovery =
        path.endsWith('/catalog') ||
        path.endsWith('/tools') ||
        (typeof body.op === 'string' && ['events', 'lookup', 'readResult'].includes(body.op))
      observed.push({ path, discovery, registration: body.registration, op: body.op })
      return !(offline && discovery)
    },
  })
  const { f, ok } = session
  await prepareModel(f)
  await prepareEnvironment(f)
  const publish = async (input) => ok('publishService', publishInput(await ok('verifyTools', input)))
  const service = await publish(writes ? outboundForm() : form())
  const tool = bindingOf(service)
  const create = async () =>
    readyRelease(f, {
      draftId: 'branches',
      fields: ['text', 'tools'],
      config: { ...baseConfig, tools: [tool] },
      second: writes ? 'reader' : undefined,
    })
  return {
    ...session,
    observed,
    publish,
    tool,
    key: bindingKey(tool),
    service,
    create,
    disconnect() {
      offline = true
      observed.length = 0
    },
  }
}

export async function approvedOrder(t, backend) {
  const session = await frozenScenario(t, { backend, writes: true })
  const { f, ok, tool, key, create } = session
  const { basisId } = await create()
  const { jobId } = await f.ok('/api/jobs', {
    agentId: 'clerk',
    submissionId: 'review',
    text: '提交出库',
    basisId,
    tool,
  })
  const p = '/api/v1/enterprise/'
  const req = {
    jobId,
    requestId: 'branches',
    step: 'reviewed',
    ordinal: 1,
    tool: key,
    args: { sku: 'MILK-01', quantity: 1 },
  }
  const ready = await f.ok(p + 'prepare', req)
  if (ready.status !== 'confirmation') throw Error('未要求本人确认')
  const callId = ready.id
  const confirmation = await f.ok(p + 'confirm', {
    requestId: 'confirm',
    id: callId,
    expectedRevision: ready.revision,
    decision: 'confirm',
  })
  const dispatch = () =>
    f.call(p + 'dispatch', { requestId: 'dispatch', id: callId, expectedRevision: confirmation.revision })
  const vote = async (actor, changes = {}) => {
    const review = await ok('readResult', { callId }, actor)
    const input = {
      callId,
      requestId: 'vote-' + actor,
      expectedRevision: review.votes,
      digest: review.digest,
      decision: 'approved',
      ...changes,
    }
    return { review, answer: await f.call('/api/v1/onboarding/reviewOrder', input, actor) }
  }
  return { ...session, jobId, callId, dispatch, vote }
}
