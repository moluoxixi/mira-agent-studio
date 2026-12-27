import { onboard, form, proposal, publishInput, bindingOf } from '../authorization/onboarding.mjs'
import { random } from '../authorization/support.mjs'
import {
  allow,
  baseConfig,
  readyRelease,
  releasePermissions,
  prepareEnvironment,
  workflow,
} from './db03-journey.mjs'
import { modelServer, prepareModel } from './db03-model-helper.mjs'

export const upgradePath = '/api/v1/creation/upgradeDrafts'
const expanded = { ...proposal, fields: ['store', 'sku', 'available'] }
export async function upgradeScenario(t, { backend, agents = ['clerk'], observe } = {}) {
  const fixture = await onboard(t, {
    backend,
    business: true,
    second: true,
    observe,
    capabilities: [...workflow, 'capabilities', 'creation', 'upgrade', 'jobs'],
    async setup(f) {
      releasePermissions(f, false)
      await modelServer(t, f)
      for (const name of ['admin', 'reader']) {
        allow(f, name, 'capabilities', 'describe')
        allow(f, name, 'creation', 'upgradeDrafts')
        allow(f, name, 'agents', 'list start save draft')
      }
    },
  })
  const { f, ok } = fixture
  await prepareModel(f)
  await prepareEnvironment(f)
  const publish = async (tool = expanded, expectedRevision = 1, source = {}) => {
    const setup = { ...form(tool), expectedRevision, ...source }
    return ok('publishService', publishInput(await ok('verifyTools', setup)))
  }
  const original = await publish(proposal, 0)
  const frozen = bindingOf(original)
  const live = {}
  for (const name of agents) {
    const config = { ...baseConfig, tools: [frozen] }
    live[name] = await readyRelease(f, {
      agentId: name,
      draftId: name + '-original',
      config,
      fields: ['text', 'tools'],
      key: name,
    })
  }
  const send = (step, data = {}, actor = 'admin') => f.ok(upgradePath, { step, ...data }, actor)
  const list = () => send('list')
  const begin = (items, requestId = random()) =>
    send('start', { items: items.map((item) => item.key), requestId })
  const advance = (batchId, slot, requestId = random()) => send('advance', { batchId, slot, requestId })
  return { ...fixture, original, frozen, live, send, list, publish, begin, advance }
}
