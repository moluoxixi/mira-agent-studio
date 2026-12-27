import assert from 'node:assert/strict'
import { isMatchingPlan, isMatchRequest } from '@mira/contracts/matching'
import { onboard, form, proposal, publishInput } from '../authorization/onboarding.mjs'
import { allow, workflow, releasePermissions } from './db03-journey.mjs'
import { begin, creation } from './db03-creation.mjs'

export const requirement = {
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
}
export const requirements = { schemaVersion: 1, vocabularyRevision: 1, confirmed: true, items: [requirement] }
export const input = {
  creationId: begin.creationId,
  requestId: 'match',
  expectedRevision: 1,
  query: '门店库存',
  maxCostE8: 100,
  requirements,
}
export const url = creation + 'match'
export const plan = creation + 'plan'
export const testPlan = async (t, business, options = {}) => {
  const group = await onboard(t, {
    capabilities: [...workflow, 'creation', 'capabilities', 'catalog', ...(options.capabilities ?? [])],
    business,
    second: options.second,
    stores: options.stores,
    async setup(f) {
      releasePermissions(f)
      for (const actor of ['admin', 'reader']) {
        allow(f, actor, 'creation', 'start read revise cancel match plan')
        allow(f, actor, 'capabilities', 'describe search')
      }
      await options.setup?.(f)
      if (options.budget !== undefined) f.config.tenants[0].budgetE8 = options.budget
    },
  })
  const { f, ok } = group
  await f.ok(creation + 'start', {
    ...begin,
    goal: '按门店核对实时库存，给出补货建议',
    forbidden: '只读，禁止下单',
  })
  const publish = async (tools = [proposal]) =>
    ok('publishService', publishInput(await ok('verifyTools', { ...form(), tools })))
  const submit = async (change = {}) => {
    const body = { ...input, ...change }
    assert.ok(isMatchRequest(body))
    const result = await f.ok(url, body)
    assert.ok(isMatchingPlan(result), JSON.stringify(result))
    return result
  }
  return { ...group, submit, publish }
}
