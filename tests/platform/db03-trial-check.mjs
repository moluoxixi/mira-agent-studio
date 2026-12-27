// Human-reviewed synthetic fixtures, deliberately independent of any model output.
const fromMs = Date.parse('2026-05-31T16:00:00Z')
const toMs = Date.parse('2026-06-30T16:00:00Z')
/** @returns {import('@mira/contracts/trial-check').TrialCheck} */
export function trialCheck({ serviceId, version, name, toolVersion, definitionDigest }) {
  return {
    schemaVersion: 1,
    rule: 'replenishment',
    fromMs,
    toMs,
    binding: { serviceId, version, name, toolVersion, definitionDigest },
    pages: [
      {
        store: 'HZ01',
        page: 1,
        more: true,
        rows: [{ recordId: 'hz-1', sku: 'A001', unit: '件', available: 9 }],
      },
      {
        store: 'NB02',
        page: 1,
        more: false,
        rows: [{ recordId: 'nb-1', sku: 'A001', unit: '件', available: 12 }],
      },
      {
        store: 'HZ01',
        page: 2,
        more: false,
        rows: [{ recordId: 'hz-2', sku: 'A002', unit: '件', available: 0 }],
      },
    ],
    facts: [
      {
        store: 'HZ01',
        sku: 'A001',
        unit: '件',
        target: 24,
        inbound: 4,
        transactions: [
          { id: 'sale-start', atMs: fromMs, quantity: 20 },
          { id: 'return', atMs: fromMs + 86400000, quantity: -3 },
          { id: 'next', atMs: toMs, quantity: 8 },
        ],
      },
      { store: 'NB02', sku: 'A001', unit: '件', target: 10, inbound: 2, transactions: [] },
      { store: 'HZ01', sku: 'A002', unit: '件', target: 8, inbound: 1, transactions: [] },
    ],
  }
}
export const expectedRows = [
  { store: 'HZ01', sku: 'A001', unit: '件', recordId: 'hz-1', netSales: 17, suggest: 11 },
  { store: 'NB02', sku: 'A001', unit: '件', recordId: 'nb-1', netSales: 0, suggest: 0 },
  { store: 'HZ01', sku: 'A002', unit: '件', recordId: 'hz-2', netSales: 0, suggest: 7 },
]
export function intent(binding) {
  return {
    reads: ['HZ01', 'NB02'].map((store) => ({
      definitionDigest: binding.definitionDigest,
      store,
      allPages: true,
    })),
    deliver: 'test-inbox',
  }
}

import { bindingOf, form, onboard, publishInput } from '../authorization/onboarding.mjs'
import {
  allow,
  baseConfig,
  prepareEnvironment,
  releasePermissions,
  saveDraft,
  workflow,
} from './db03-journey.mjs'
import { modelServer, prepareModel } from './db03-model-helper.mjs'
import { isAgentSample } from '@mira/contracts/agent-studio'

/**
 * @typedef {{
 *   plan: ReturnType<typeof intent> & { order?: boolean },
 *   rows: { rows: Array<Omit<(typeof expectedRows)[number], 'suggest'> & { suggest: number | null }> }
 * }} Replies
 * @param {import('node:test').TestContext} t
 * @param {{
 *   backend?: 'java' | 'hono', capabilities?: string[],
 *   setup?: NonNullable<Parameters<typeof onboard>[1]>['setup'],
 *   modelResponse?: (phase: 'plan' | 'rows', prompt: string, replies: Replies) => unknown
 * }} [options]
 */
export async function trialFixture(t, { backend, setup, modelResponse, capabilities = [] } = {}) {
  /** @type {Awaited<ReturnType<typeof modelServer>> | undefined} */
  let installed
  const fixture = await onboard(t, {
    backend,
    curator: true,
    business: true,
    capabilities: [...workflow, 'capabilities', 'catalog', 'creation', ...capabilities],
    async setup(f) {
      releasePermissions(f)
      allow(f, 'reviewer', 'agents', 'curate samples setSamples')
      for (const actor of ['admin', 'reviewer']) {
        allow(f, actor, 'capabilities', 'search describe')
        allow(f, actor, 'enterprise', 'read')
      }
      installed = await modelServer(t, f)
      await setup?.(f)
    },
  })
  const { ok, f } = fixture
  const provider = installed
  if (!provider) throw Error('试跑模型未启动')
  await prepareModel(f)
  await prepareEnvironment(f)
  const service = await ok('publishService', publishInput(await ok('verifyTools', form())))
  const tool = bindingOf(service)
  const check = trialCheck(tool)
  const holdout = {
    id: 'independent',
    question:
      '按店和商品区分，核对区间内净销量，按目标量减可用量和已确认在途量、最低为零给出建议。只读，不下单。',
    contains: '按独立核题的每一行与原记录复算，不允许遗漏末页',
    required: true,
    holdout: true,
    check,
  }
  if (!isAgentSample(holdout)) throw Error('独立核题样本不符合题集契约')
  const draft = { agentId: saveDraft.agentId, draftId: saveDraft.draftId, expectedRevision: 1 }
  const config = { ...baseConfig, tools: [tool] }
  await f.ok('/api/action', { ...saveDraft, config })
  /** @type {Replies} */
  const responses = { plan: intent(tool), rows: { rows: structuredClone(expectedRows) } }
  provider.state.pause = async () => {
    const prompt = provider.calls.at(-1).request.messages.at(-1).content
    const phase = prompt.includes('MIRA_TRIAL_PLAN') ? 'plan' : 'rows'
    const selected = modelResponse ? await modelResponse(phase, prompt, responses) : responses[phase]
    provider.state.response = typeof selected === 'string' ? selected : JSON.stringify(selected)
  }
  return { ...fixture, provider, service, tool, check, holdout, draft, config, responses }
}
