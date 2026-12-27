import assert from 'node:assert/strict'
import test from 'node:test'
import { shallowRef } from 'vue'
import { visit } from '../../helpers/studio.ts'
import { assertGuardedButtons, compileView } from '../../helpers/vue.ts'
import { PlatformError, explain } from '../../../src/utils/request/platform.ts'
import { managementFor } from '../../../src/modules/management/gateway/approval.ts'

test('手动接入保留原操作，改动后不能发布先前的核验结果', async (t) => {
  const ctx = visit(t, 'mcp')
  const file = 'modules/resources/mcp/components/OnboardingPanel/index'
  assertGuardedButtons(compileView(file + '.vue').source)
  const { imports, read } = ctx
  const digest = 'g'.repeat(43)
  const param = { name: 'store', choices: ['HZ01'] }
  const output = [{ name: 'sku', type: 'string' }]
  const operation = {
    id: 'items',
    title: '门店库存',
    method: 'GET',
    path: '/items',
    revision: 1,
    effect: 'read',
    parameters: [param],
    output,
  }
  const connection = {
    connectionId: 'chain',
    title: '门店库存',
    expiresMs: Date.now() + 60000,
    operations: [operation],
  }
  const tool = {
    name: 'store_inventory_list',
    title: '门店库存',
    operation: 'items',
    toolVersion: 1,
    routeRevision: 1,
    routeDigest: digest,
    definitionDigest: digest,
    approvalRevision: 1,
    effect: 'read',
    parameters: [param],
    fields: output,
  }
  const sent: string[] = []
  let publishId: string | undefined
  imports['utils/request/platform'] = {
    principal: shallowRef({ tenant: 'north', space: 'sales', actor: 'admin', identityEpoch: 1 }),
    requestId: () => crypto.randomUUID(),
    can: () => true,
    PlatformError,
    explain,
    post: async (path: string, input: Record<string, unknown> = {}) => {
      sent.push(path)
      if (path.endsWith('/verifyTools'))
        return {
          ...input,
          state: 'verified',
          digest,
          tools: [tool],
          checks: [{ state: 'verified', name: tool.name, rows: 1 }],
        }
      if (path.endsWith('/publishService')) {
        publishId = input.requestId as string
        throw new PlatformError(503, 'UNAVAILABLE')
      }
      if (input.requestId) return { requestId: input.requestId, state: 'unknown' }
      return input.sources ? { connections: [connection] } : { items: [] }
    },
  }
  imports['modules/management/gateway/public'] = { managementFor }
  for (const key of ['composables/useUi', 'composables/useOperation', 'modules/resources/mcp/client'])
    imports[key] = read(key + '.ts')
  const page = await ctx.mount(file)
  assert.equal(page.connectionId.value, 'chain')
  assert.equal(page.operationId.value, 'items')
  assert.equal(page.method.value, 'GET')
  assert.ok(page.invalid.value)
  page.name.value = tool.name
  page.serviceId.value = 'branches'
  await page.verify()
  assert.equal(page.review.value.state, 'verified')
  page.fields.value = []
  assert.equal(page.review.value, undefined)
  await page.publish()
  assert.equal(publishId, undefined)
  page.fields.value = ['sku']
  await page.verify()
  await page.publish()
  assert.ok(publishId)
  assert.equal(page.pending.value, publishId)
  await page.recover()
  assert.equal(page.pending.value, publishId)
  assert.equal(page.opened.value, undefined)
  assert.equal(sent.filter((path) => path.endsWith('/publishService')).length, 1)
})
