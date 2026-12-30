import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import * as creation from '@mira/contracts/creation'
import { shallowRef } from 'vue'
import { deferred, visit } from '../../helpers/studio.ts'
import { assertGuardedButtons, compileView } from '../../helpers/vue.ts'
import { PlatformError, explain } from '../../../src/utils/request/platform.ts'
import { managementFor } from '../../../src/modules/management/gateway/approval.ts'

async function onboarding(t: TestContext) {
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
    output: [...output, { name: 'count', type: 'integer' }],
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
  imports['@mira/contracts/creation'] = creation
  for (const key of ['composables/useUi', 'composables/useOperation', 'modules/resources/mcp/client'])
    imports[key] = read(key + '.ts')
  const page = await ctx.mount(file)
  return { ctx, page, sent, connection, tool, published: () => publishId }
}

test('手动接入保留原操作，改动后不能发布先前的核验结果', async (t) => {
  const { page, sent, tool, published } = await onboarding(t)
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
  assert.equal(published(), undefined)
  page.fields.value = ['sku']
  await page.verify()
  await page.publish()
  assert.ok(published())
  assert.equal(page.pending.value, published())
  await page.recover()
  assert.equal(page.pending.value, published())
  assert.equal(page.opened.value, undefined)
  assert.equal(sent.filter((path) => path.endsWith('/publishService')).length, 1)
})

test('MCP 建议经本人确认后只回填匹配的手动表单，保留手改并撤销旧核验', async (t) => {
  const { ctx, page, sent, tool } = await onboarding(t)
  const advice = {
    serviceId: 'branches',
    name: tool.name,
    method: 'GET' as const,
    path: '/items',
    parameters: ['store'],
    fields: ['sku'],
  }
  assert.equal(page.mcpSource.value, 'GET /items\n输入 store\n返回 sku, count')
  const { imports, mount } = ctx
  const requests: string[] = []
  let goal = '',
    state = 'editing',
    creationId = ''
  imports['modules/workbench/agent/client'] = {
    async creationCommand(op: string, input: Record<string, unknown>) {
      requests.push(String(input.step ?? op))
      if (op === 'start') {
        creationId = String(input.creationId)
        goal = String(input.goal)
        assert.doesNotMatch(goal, /HZ01|chain/)
      }
      if (input.step === 'prepare') state = 'reserved'
      if (input.step === 'send') state = 'ready'
      if (op === 'accept') {
        assert.equal(input.mcpDecision, 'apply')
        assert.equal(input.expectedRevision, 3)
        assert.equal(input.batch, 2)
        state = 'completed'
      }
      return { creationId, revision: requests.length }
    },
    async readCreation() {
      return {
        kind: 'mcp',
        state,
        creationId,
        revision: requests.length,
        goal,
        forbidden: '',
        ...(requests.length > 1 && { batch: 2 }),
        ...(requests.length > 2 && { mcpSuggestion: advice }),
      }
    },
  }
  const panel = await mount('modules/workbench/agent/components/CreationPanel/index', {
    kind: 'mcp',
    mcpSource: page.mcpSource.value,
  })
  panel.goal.value = 'Authorization: Bearer not-for-ai'
  assert.ok(panel.goalReason.value)
  panel.goal.value = '查询门店库存'
  panel.includeMcpSource()
  await panel.start()
  assert.equal(goal, '查询门店库存\n' + page.mcpSource.value)
  assert.ok(panel.generative.value)
  panel.modelId.value = 'basic'
  await panel.prepare()
  await panel.send()
  assert.equal(page.serviceId.value, '')
  assert.deepEqual(requests, ['start', 'prepare', 'send'])
  assert.ok(page.mcpReason({ ...advice, fields: ['cost'] }, ''))
  assert.ok(page.mcpReason({ ...advice, path: '/other' }, ''))
  page.serviceId.value = 'handwritten'
  await page.fillMcp(panel.progress.value.mcpSuggestion, '', panel.decideMcp)
  assert.deepEqual(requests, ['start', 'prepare', 'send', 'accept'])
  assert.equal(page.serviceId.value, 'handwritten')
  assert.equal(page.name.value, tool.name)
  assert.deepEqual(page.fields.value, ['sku'])
  assert.equal(page.dirty.value, true)
  assert.equal(
    sent.some((path) => /verifyTools|publishService/.test(path)),
    false,
  )
  await page.verify()
  assert.equal(page.review.value.state, 'verified')
  await page.fillMcp({ ...advice, fields: ['count'] }, '', async () => true)
  assert.deepEqual(page.fields.value, ['sku'])
  assert.equal(page.review.value, undefined)
  await page.publish()
  assert.equal(
    sent.some((path) => path.endsWith('/publishService')),
    false,
  )
})

test('回填前重读操作，授权范围变化或等待采纳期间修改表单都不代填', async (t) => {
  const { ctx, page, connection, tool } = await onboarding(t)
  const advice = {
    serviceId: 'inventory',
    name: tool.name,
    method: 'GET',
    path: '/items',
    parameters: ['store'],
    fields: ['sku'],
  }
  const operation = connection.operations[0]
  const request = ctx.imports['utils/request/platform']
  let decides = 0
  for (const patch of [{ revision: 2 }, { output: [] }, { effect: 'write' }]) {
    request.post = async () => ({
      connections: [{ ...connection, operations: [{ ...operation, ...patch }] }],
    })
    await page.fillMcp(advice, '禁止写入', async () => {
      decides++
      return true
    })
    assert.equal(decides, 0)
    assert.equal(page.serviceId.value, '')
  }
  request.post = async () => ({ connections: [connection] })
  const pending = deferred<boolean>()
  const started = deferred<void>()
  const applying = page.fillMcp(advice, '', () => {
    started.resolve()
    return pending.promise
  })
  await started.promise
  page.name.value = 'human_name'
  pending.resolve(true)
  await applying
  assert.equal(page.name.value, 'human_name')
  assert.equal(page.serviceId.value, '')
  assert.match(page.error.value, /表单已更改/)
})
