import test from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'
import { deferred, visit } from '../../helpers/studio.ts'
import { useOperation } from '../../../src/composables/useOperation.ts'
import { PlatformError, requestId } from '../../../src/utils/request/platform.ts'
import * as permissions from '../../../src/modules/workbench/agent/permission.ts'
import * as checks from '../../../src/modules/workbench/agent/checks.ts'
import * as agentStudio from '@mira/contracts/agent-studio'
import type { TestContext } from 'node:test'

const binding = {
  serviceId: 'branches',
  version: 1,
  name: 'inventory',
  toolVersion: 3,
  definitionDigest: 'a'.repeat(43),
}
const check = {
  schemaVersion: 1,
  rule: 'replenishment',
  binding,
  fromMs: 100,
  toMs: 200,
  pages: [
    { store: 'HZ', page: 1, more: false, rows: [{ sku: 'p01', unit: '件', recordId: 'one', available: 9 }] },
  ],
  facts: [{ sku: 'p01', unit: '件', store: 'HZ', target: 24, inbound: 4, transactions: [] }],
}
const ordinary = { id: 'manual', question: '原手工题', contains: '保留' }
const initial = {
  revision: 2,
  items: [
    ordinary,
    { id: 'fixed', question: '另一道保留题', contains: '仍需复核', holdout: true, required: true },
  ],
}
async function open(t: TestContext) {
  const { mount, imports, read, studio } = visit(t, 'agents/checks')
  const grants = [
    'agents.curate',
    'agents.samples',
    'agents.setSamples',
    'capabilities.describe',
    'enterprise.read',
    'onboarding.readResult',
  ]
  const principal = ref({ space: 'sales' })
  const can = (key: string) => grants.includes(key)
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = { principal, can, requestId, PlatformError }
  imports['modules/resources/authoring/public'] = read(
    'modules/resources/authoring/composables/useResourceAction.ts',
  )
  imports['modules/workbench/agent/permission'] = permissions
  imports['modules/workbench/agent/checks'] = checks
  const state = { reads: 0, wrong: false, pause: false, lose: false, failure: '', offline: false }
  const wait = deferred<void>()
  imports['modules/resources/catalog/public'] = {
    describeCapability: async () => {
      state.reads++
      if (state.offline) throw new PlatformError(503, 'UNAVAILABLE')
      if (state.pause) await wait.promise
      return {
        definition: { digest: binding.definitionDigest, action: 'stock.read', effect: 'read', title: '库存' },
        access: { path: 'gateway', bind: false },
      }
    },
  }
  imports['modules/resources/mcp/public'] = {
    activeService: async () => ({
      state: 'published',
      ...binding,
      canBind: false,
      tools: [
        {
          ...binding,
          definitionDigest: state.wrong ? 'other' : binding.definitionDigest,
          effect: 'read',
          policy: { action: 'stock.read', effect: 'read' },
        },
      ],
    }),
  }
  type Save = {
    agentId: string
    samples: agentStudio.AgentSample[]
    expectedRevision: number
    requestId: string
    lookupOnly?: true
  }
  const writes: Save[] = []
  imports['@mira/contracts/agent-studio'] = agentStudio
  imports['utils/request/platform'].post = async (url: string, body: Save) => {
    if (url === '/api/v1/agents/samples') return structuredClone(initial)
    assert.equal(url, '/api/v1/agents/setSamples')
    writes.push(body)
    if (state.lose) {
      state.lose = false
      throw new PlatformError(502, 'BAD_RESPONSE')
    }
    if (state.failure) throw new PlatformError(409, state.failure)
    return { revision: body.expectedRevision + 1, count: body.samples.length }
  }
  imports['modules/workbench/agent/client'] = read('modules/workbench/agent/client.ts')
  const page = await mount('modules/workbench/agent/components/Checks/index')
  page.target.value = 'clerk'
  await page.load()
  page.edit(undefined, true)
  page.question.value = '按店补货'
  page.contains.value = '独立核对'
  return { page, writes, studio, grants, state, wait, principal }
}

test('T70 核题人只读确切版本，选择前不能保存，丢回执按原号重查并原样保留其他题', async (t) => {
  const { page, writes, studio, state } = await open(t)
  assert.equal(studio.ui.dirty, true)
  await page.inspect(new File([JSON.stringify(check)], 'case.json'))
  assert.equal(page.verified.value.file, 'case.json')
  assert.match(page.reason.value, /选择/)
  await page.save()
  assert.equal(writes.length, 0)
  page.choose()
  assert.match(page.reason.value, /确认/)
  page.confirmed.value = true
  state.lose = true
  await page.save()
  assert.equal(writes.length, 1)
  assert.equal(state.reads, 2)
  assert.ok(page.op.key)
  await page.op.retry()
  assert.ok(!('lookupOnly' in writes[0]))
  assert.deepEqual(writes[1], { ...writes[0], lookupOnly: true })
  assert.equal(state.reads, 3)
  assert.deepEqual(writes[0].samples.slice(0, 2), initial.items)
  assert.deepEqual(writes[0].samples[2], {
    id: writes[0].samples[2].id,
    question: '按店补货',
    contains: '独立核对',
    required: true,
    holdout: true,
    check,
  })
  assert.equal(page.samples.value.revision, 3)
  assert.equal(studio.ui.dirty, false)
  page.edit(page.samples.value.items[0], false)
  assert.equal(page.editing.value, false)
  page.edit(page.samples.value.items[1], false)
  page.confirmed.value = true
  assert.match(page.reason.value, /尚未修改/)
  await page.save()
  assert.equal(writes.length, 2)
  page.question.value = '替换第二题'
  assert.equal(page.confirmed.value, false)
  page.confirmed.value = true
  await page.save()
  assert.ok(!('lookupOnly' in writes[2]))
  assert.equal(writes[2].samples.length, 3)
  assert.deepEqual(writes[2].samples[0], ordinary)
  assert.deepEqual(writes[2].samples[2], writes[0].samples[2])
  assert.equal(writes[2].samples[1].question, '替换第二题')
})
test('T70 保存前只读核验未完成时不生成待核单，发出后仅查原单，明确冲突才结束核对', async (t) => {
  const { page, writes, state } = await open(t)
  page.raw.value = JSON.stringify(check)
  async function submit(offline: boolean) {
    await page.inspect()
    page.choose()
    page.confirmed.value = true
    state.offline = offline
    state.lose = true
    await page.save()
    state.offline = false
  }
  await submit(true)
  assert.equal(writes.length, 0)
  assert.equal(page.op.key, undefined)
  await submit(false)
  state.offline = true
  await page.op.retry()
  assert.equal(writes.length, 1)
  assert.equal(page.op.key, writes[0].requestId)
  state.offline = false
  for (const code of ['DELIVERY_UNKNOWN', 'BAD_RESPONSE', 'REVISION_CONFLICT']) {
    state.failure = code
    await page.op.retry()
    assert.deepEqual(writes.at(-1), { ...writes[0], lookupOnly: true })
    assert.equal(page.samples.value.revision, 2)
    assert.equal(page.op.success, '')
    assert.equal(!!page.op.key, code !== 'REVISION_CONFLICT')
  }
  assert.equal(writes.length, 4)
  assert.match(page.op.error, /题集或授权已变化/)
})
test('T70 伪造文件在本地拒绝，保存前工具版本或核题资格改变不再沿用旧预览', async (t) => {
  const { page, writes, state, grants } = await open(t)
  page.raw.value = JSON.stringify({ ...check, recipient: 'someone' })
  await page.inspect()
  assert.match(page.op.error, /格式/)
  assert.equal(state.reads, 0)
  page.raw.value = JSON.stringify(check)
  await page.inspect()
  page.choose()
  page.confirmed.value = true
  state.wrong = true
  await page.save()
  assert.equal(writes.length, 0)
  assert.equal(page.verified.value, undefined)
  assert.ok(page.op.error)
  state.wrong = false
  await page.inspect()
  page.choose()
  page.confirmed.value = true
  grants.splice(grants.indexOf('agents.curate'), 1)
  await page.save()
  assert.equal(writes.length, 0)
})
test('T70 账号或空间变化丢弃迟到的文件核验和原题集', async (t) => {
  const { page, state, wait, principal } = await open(t)
  page.raw.value = JSON.stringify(check)
  state.pause = true
  const task = page.inspect()
  principal.value = { space: 'other' }
  principal.value = { space: 'sales' }
  wait.resolve()
  await task
  assert.equal(page.samples.value, undefined)
  assert.equal(page.verified.value, undefined)
  assert.equal(page.editing.value, false)
  assert.equal(page.raw.value, '')
})
