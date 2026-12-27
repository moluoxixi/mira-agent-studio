import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { nextTick, reactive } from 'vue'
import { deferred, visit } from '../../helpers/studio.ts'
import { useOperation } from '../../../src/composables/useOperation.ts'
import { ui, useUnsaved } from '../../../src/composables/useUi.ts'
import { requestId } from '../../../src/utils/request/platform.ts'
import * as client from '../../../src/modules/workbench/agent/client.ts'
import * as studio from '../../../src/modules/workbench/agent/studio.ts'
import * as sharing from '../../../src/modules/workbench/agent/sharing.ts'

const root = 'modules/workbench/agent/'
function setup(t: TestContext, path: string) {
  const { mount, imports } = visit(t, path)
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = { can: () => true, requestId }
  imports[root + 'studio'] = studio
  imports[root + 'sharing'] = sharing
  imports[root + 'client'] = client
  return mount
}

test('T50 翻页后仍用选中稿号比较，列表冲突清除旧视图并从首页重开', async (t) => {
  const mount = setup(t, 'agents/drafts')
  const calls: unknown[] = []
  const draft = {
    agentId: 'a',
    draftId: 'd41',
    revision: 2,
    changedMs: 10,
    title: '盘点',
    sourceVersion: null,
  }
  let changed = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const query = JSON.parse(String(init.body))
    calls.push([url, query])
    if (url.endsWith('/diff')) return Response.json({ changed: ['prompt'] })
    if (!query.pageToken) return Response.json({ kind: 'drafts', items: [draft], nextPageToken: 'next' })
    if (changed) return Response.json({ code: 'REVISION_CONFLICT' }, { status: 409 })
    return Response.json({ kind: 'drafts', items: [{ ...draft, draftId: 'd01' }] })
  })
  const list = await mount(root + 'components/DraftList/index', { versions: false })
  list.select(list.page.value.items[0])
  await list.run(() => list.load(1))
  await list.diff(list.page.value.items[0])
  assert.match(list.changes.value, /角色指令/)
  assert.deepEqual(calls, [
    ['/api/v1/agents/list', { kind: 'drafts' }],
    ['/api/v1/agents/list', { kind: 'drafts', pageToken: 'next' }],
    ['/api/v1/agents/diff', { agentId: 'a', before: 'd41', after: 'd01' }],
  ])
  await list.run(() => list.load(0))
  changed = true
  await list.run(() => list.load(1))
  assert.match(list.error.value, /刷新/)
  assert.equal(list.page.value, undefined)
  assert.equal(list.compare.value, undefined)
  await list.run(list.refresh)
  assert.equal(list.index.value, 0)
  assert.deepEqual(calls.at(-1), calls[0])
})

test('T50 共享页深链按服务端有效版翻页，精确选中末页的版本并保留授权表单', async (t) => {
  const mount = setup(t, 'agents/grants/a/1')
  const calls: unknown[] = []
  const release = {
    agentId: 'a',
    state: 'active',
    version: 2,
    reviewId: 'r2',
    title: '盘点',
    publishedMs: 10,
  }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/v1/grants/list') return Response.json({ items: [] })
    assert.equal(url, '/api/v1/agents/list')
    const query = JSON.parse(String(init.body))
    calls.push(query)
    return Response.json(
      query.pageToken
        ? { kind: 'versions', items: [{ ...release, version: 1, reviewId: 'r1' }] }
        : { kind: 'versions', items: [release], nextPageToken: 'more' },
    )
  })
  const board = await mount(root + 'components/SharingBoard/index', { tab: 'grants' })
  assert.equal(board.issuing.value, true)
  const form = await mount(
    root + 'components/GrantRequest/index',
    reactive({
      get versions() {
        return board.versions.value
      },
      get more() {
        return !!board.nextVersionPage.value
      },
      get loading() {
        return board.busy.value
      },
    }),
  )
  assert.equal(form.selected.value, undefined)
  form.target.value = 'store'
  await board.run(board.loadVersions)
  await nextTick()
  assert.deepEqual(calls, [
    { kind: 'versions', state: 'active' },
    { kind: 'versions', state: 'active', pageToken: 'more' },
  ])
  assert.equal(board.nextVersionPage.value, undefined)
  assert.equal(form.selected.value.reviewId, 'r1')
  assert.equal(form.target.value, 'store')
})

test('T64 创建面板先核价再明确发送，取消与迟到建议竞态不回写', async (t) => {
  const { imports, mount } = visit(t, 'agents/new')
  imports['composables/useUi'] = { useUnsaved }
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = { can: () => true, requestId, explain: () => '请核对原号' }
  const draft = { agentId: 'a', draftId: 'd', revision: 0 }
  const props = reactive({ kind: 'agent', draft, blocked: '' })
  const calls: string[] = []
  let state = 'editing',
    revision = 0,
    creationId = ''
  const pause = deferred<void>()
  imports[root + 'client'] = {
    async creationCommand(op: string, input: Record<string, unknown>) {
      calls.push(String(input.step ?? op))
      if (op === 'start') creationId = String(input.creationId)
      else assert.equal(input.expectedRevision, revision)
      revision++
      if (input.step === 'prepare') state = 'reserved'
      if (input.step === 'send') {
        state = 'generating'
        await pause.promise
      } else if (op === 'cancel') state = 'cancelled'
      return { creationId, revision, draft }
    },
    async readCreation(key: string) {
      assert.equal(key, creationId)
      return {
        kind: 'agent',
        state,
        revision,
        creationId,
        draft,
        goal: '整理明细',
        forbidden: '禁止发送',
        ...(revision > 1 && {
          batch: 2,
          origin: 'original',
          call: { modelId: 'basic', modelVersion: 1, billing: state === 'reserved' ? 'held' : 'sent' },
        }),
      }
    },
  }
  const panel = await mount(root + 'components/CreationPanel/index', props)
  assert.ok(panel.visible.value)
  panel.goal.value = '整理明细'
  panel.forbidden.value = '禁止发送'
  assert.equal(ui.dirty, true)
  ui.dirty = false
  assert.equal(ui.dirty, true)
  await panel.start()
  assert.equal(ui.dirty, false)
  panel.modelId.value = 'basic'
  await panel.prepare()
  assert.deepEqual(calls, ['start', 'prepare'])
  assert.equal(panel.progress.value.origin, 'original')
  const sending = panel.send()
  await panel.send()
  await panel.cancel()
  pause.resolve()
  await sending
  assert.deepEqual(calls, ['start', 'prepare', 'send', 'cancel'])
  assert.equal(panel.progress.value.state, 'cancelled')
  assert.equal(panel.progress.value.suggestions, undefined)
  panel.reset()
  assert.equal(panel.key.value, '')
  assert.equal(panel.progress.value, undefined)
})

test('T64 采纳只提交字段名，手工未保存时禁用且提示，离开后不应用迟到回执', async (t) => {
  const { imports, mount } = visit(t, 'agents/edit/a/d')
  imports['composables/useUi'] = { useUnsaved }
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = { can: () => true, requestId }
  const draft = { agentId: 'a', draftId: 'd', revision: 1 }
  const props = reactive({ kind: 'agent', draft, blocked: '请先保存手工修改' })
  const received: unknown[] = []
  const pause = deferred<void>()
  let calls = 0
  imports[root + 'client'] = {
    async readCreation() {
      return {
        kind: 'agent',
        creationId: 'creation',
        goal: '目标',
        forbidden: '',
        revision: 3,
        batch: 2,
        draft,
        state: 'ready',
        suggestions: { title: '待采纳', prompt: '另一条建议' },
      }
    },
    async creationCommand(op: string, input: Record<string, unknown>) {
      calls++
      assert.equal(op, 'accept')
      assert.deepEqual(input, {
        creationId: 'creation',
        expectedRevision: 3,
        batch: 2,
        draftRevision: 1,
        requestId: input.requestId,
        accepted: ['title'],
        rejected: [],
      })
      await pause.promise
      return { draft: { ...draft, revision: 2 } }
    },
  }
  const panel = await mount(root + 'components/CreationPanel/index', props, (...args: unknown[]) =>
    received.push(args),
  )
  panel.key.value = 'creation'
  await panel.refresh(true)
  assert.match(panel.decideReason.value, /保存手工修改/)
  props.blocked = ''
  assert.equal(panel.decideReason.value, false)
  const accepting = panel.decide('title', true)
  await panel.decide('title', true)
  panel.unmount()
  pause.resolve()
  await accepting
  assert.equal(calls, 1)
  assert.deepEqual(received, [])
})

test('T66 采纳只发送已选路径和基稿摘要，切换稿件后禁止回填上一份选择', async (t) => {
  const { imports, mount } = visit(t, 'skills')
  imports['composables/useUi'] = { useUnsaved }
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = { can: () => true, requestId }
  const pin = { id: 'skill', revision: 1, digest: 'a'.repeat(64) }
  const props = reactive({ kind: 'skill', skillDraft: pin })
  const row = {
    kind: 'skill',
    creationId: 'skill-session',
    goal: '比较现货',
    forbidden: '只读',
    state: 'ready',
    revision: 3,
    skillDraft: pin,
    batch: 2,
    fileSuggestions: [{ path: 'references/one.md', action: 'add', text: '不应投送' }],
  }
  const next = { ...pin, revision: 2, digest: 'b'.repeat(64) }
  const calls: unknown[] = []
  imports[root + 'client'] = {
    async readCreation() {
      return row
    },
    async creationCommand(op: string, input: { requestId: string }) {
      assert.equal(op, 'accept')
      calls.push(input)
      assert.deepEqual(input, {
        requestId: input.requestId,
        creationId: 'skill-session',
        expectedRevision: 3,
        batch: 2,
        draftRevision: 1,
        draftDigest: pin.digest,
        accepted: ['references/one.md'],
        rejected: [],
      })
      return { creationId: 'skill-session', revision: 4, batch: 2, skillDraft: next }
    },
  }
  const emitted: unknown[] = []
  const panel = await mount(root + 'components/CreationPanel/index', props, (...args: unknown[]) =>
    emitted.push(args),
  )
  panel.key.value = 'skill-session'
  await panel.restore()
  props.skillDraft = { ...pin, id: 'different' }
  await panel.decideFiles(['references/one.md'], [])
  assert.equal(calls.length, 0)
  props.skillDraft = pin
  await panel.decideFiles(['references/one.md'], [])
  assert.equal(calls.length, 1)
  assert.deepEqual(emitted, [['skillSaved', next]])
})

import { ref } from 'vue'
import { PlatformError } from '../../../src/utils/request/platform.ts'
import * as currency from '../../../src/modules/management/usage/public.ts'
import * as definitions from '@mira/contracts/skills'
import * as checks from '@mira/domain/skill-requirements'

test('T68 恢复原费用和附加需求，重新匹配不丢候选，授权改变或撤回后不得采纳迟到结果', async (t) => {
  const { imports, mount } = visit(t, 'agents/edit/helper/first')
  const principal = ref({ space: 'sales' })
  imports['utils/request/platform'] = { can: () => true, principal, requestId, PlatformError }
  imports['composables/useOperation'] = { useOperation }
  imports['modules/management/usage/public'] = currency
  imports['@mira/contracts/skills'] = definitions
  imports['@mira/domain/skill-requirements'] = checks
  imports[root + 'studio'] = studio
  const tool = { kind: 'tool', id: 'lookup', serviceId: 'shops', serviceVersion: 1, version: 2 }
  const selection = {
    requirementId: 'stock',
    ref: tool,
    digest: 'a'.repeat(64),
    calls: 1,
    costE8: 7,
    title: '库存',
  }
  const requirements = {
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
        count: 1,
        freshnessSeconds: 30,
        required: true,
        allowManual: false,
        inputs: [{ name: 'store', source: 'user' }],
        outputs: [{ name: 'available', unit: '件', meaning: '可用量' }],
        forbidden: [],
      },
    ],
  }
  const needs = [{ requirementId: 'stock', expectedKind: 'skill', title: '补货规则' }]
  const plan = {
    planId: 'current',
    creationId: 'creation',
    revision: 3,
    draftRevision: 1,
    requirementRevision: 1,
    query: '门店库存',
    maxCostE8: 139,
    needs,
    candidates: [tool],
    requirements,
    selections: [selection],
  }
  const props = reactive({
    progress: { creationId: 'creation', state: 'editing', revision: 3, draft: { revision: 1 } },
    select: () => {
      picked++
      return '已选入原稿'
    },
  })
  const sent: unknown[] = []
  let picked = 0
  const waiting = deferred<void>()
  let denied = false
  imports[root + 'client'] = {
    readMatchingPlan: async () => {
      if (denied) throw new PlatformError(403, 'FORBIDDEN')
      return plan
    },
    matchCreation: async (input: unknown) => {
      sent.push(input)
      return plan
    },
  }
  imports['modules/resources/catalog/public'] = {
    describeCapability: async () => {
      await waiting.promise
      return { access: { bind: true }, definition: { digest: selection.digest } }
    },
  }
  const panel = await mount(root + 'components/MatchingPanel/index', props)
  await panel.match(true)
  assert.equal(panel.dirty.value, false)
  assert.equal(panel.query.value, plan.query)
  assert.equal(panel.budget.value, plan.maxCostE8)
  assert.deepEqual(panel.needs.value, needs)
  assert.deepEqual(panel.candidates.value, [tool])
  assert.equal(panel.reason.value, false)
  await panel.match()
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0], {
    query: plan.query,
    maxCostE8: 139,
    requirements,
    needs,
    candidates: [tool],
    creationId: 'creation',
    expectedRevision: 3,
    requestId: (sent[0] as { requestId: string }).requestId,
  })
  plan.candidates = []
  await panel.match(true)
  await panel.match()
  assert.deepEqual((sent[1] as { candidates: unknown[] }).candidates, [])
  plan.candidates = [tool]
  await panel.match(true)
  const pending = panel.accept(selection)
  await nextTick()
  principal.value = { space: 'store' }
  principal.value = { space: 'sales' }
  waiting.resolve()
  await pending
  assert.equal(picked, 0)
  assert.equal(panel.plan.value, undefined)
  assert.deepEqual(panel.candidates.value, [])
  props.progress = { ...props.progress, revision: 4, draft: { revision: 2 } }
  await panel.match(true)
  assert.equal(panel.plan.value.planId, plan.planId)
  denied = true
  await panel.accept(selection)
  assert.equal(panel.plan.value, undefined)
  assert.match(panel.error.value, /授权/)
  assert.equal(picked, 0)
})

test('T67/T69 只读恢复旧方案，重配保留原需求与费用，确切交回项不能重复采纳', async (t) => {
  const { imports, mount } = visit(t, 'agents/edit/helper/first')
  const principal = ref({ space: 'sales' })
  imports['utils/request/platform'] = { can: () => true, principal, requestId, PlatformError }
  imports['composables/useOperation'] = { useOperation }
  imports['modules/management/usage/public'] = currency
  imports['@mira/contracts/skills'] = definitions
  imports['@mira/domain/skill-requirements'] = checks
  imports[root + 'studio'] = studio
  const requirements = {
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
        count: 2,
        freshnessSeconds: 0,
        required: true,
        allowManual: false,
        forbidden: [],
        inputs: [{ name: 'store', source: 'user' }],
        outputs: [{ name: 'available', unit: '件', meaning: '可用量' }],
      },
    ],
  }
  const needs = [{ requirementId: 'stock', expectedKind: 'skill', title: '补货计划' }]
  const old = {
    creationId: 'a',
    planId: 'before',
    state: 'missing',
    revision: 4,
    draftRevision: 2,
    requirementRevision: 1,
    query: '门店库存',
    maxCostE8: 100,
    requirements,
    needs,
    selections: [],
    gaps: [{ requirementId: 'stock', expectedKind: 'skill' }],
  }
  const tool = {
    requirementId: 'stock',
    ref: { kind: 'tool', serviceId: 'branches', serviceVersion: 1, id: 'inventory', version: 3 },
    digest: 'v3',
    costE8: 7,
    calls: 1,
  }
  const skill = {
    requirementId: 'stock',
    ref: { kind: 'skill', id: 'reorder', version: 1 },
    digest: 'skill',
    costE8: 0,
    calls: 0,
  }
  const service = { ...skill, ref: { kind: 'service', id: 'branches', version: 1 } }
  const current = {
    ...old,
    planId: 'new',
    state: 'ready',
    revision: 6,
    draftRevision: 4,
    requirementRevision: 2,
    selections: [tool, skill],
    gaps: [],
  }
  const bound = {
    serviceId: 'branches',
    version: 1,
    name: 'inventory',
    toolVersion: 3,
    definitionDigest: 'v3',
  }
  let lookups = 0,
    picked = 0
  const commands: unknown[] = []
  imports[root + 'client'] = {
    async readMatchingPlan() {
      lookups++
      return old
    },
    async matchCreation(input: unknown) {
      commands.push(input)
      return current
    },
  }
  const props = reactive({
    progress: { creationId: 'a', state: 'completed', revision: 6, draft: { revision: 4 } },
    restoreEpoch: 1,
    boundTools: [bound],
    blocked: '正在刷新原稿',
    select: () => {
      picked++
      return '已选入'
    },
  })
  const events: unknown[][] = []
  const panel = await mount(root + 'components/MatchingPanel/index', props, (...args: unknown[]) =>
    events.push(args),
  )
  assert.equal(lookups, 0)
  props.blocked = ''
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(lookups, 1)
  assert.equal(panel.adopted.value, true)
  assert.deepEqual(commands, [])
  assert.deepEqual(panel.needs.value, needs)
  assert.equal(panel.budget.value, 100)
  await panel.match()
  assert.deepEqual(commands, [
    {
      creationId: 'a',
      expectedRevision: 6,
      query: old.query,
      maxCostE8: 100,
      needs,
      requirements,
      requestId: (commands[0] as { requestId: string }).requestId,
    },
  ])
  assert.equal(panel.adopted.value, false)
  assert.ok(events.some(([name]) => name === 'matched'))
  assert.ok(panel.inDraft(skill))
  assert.ok(panel.inDraft(tool))
  assert.ok(panel.inDraft(service))
  assert.equal(panel.inDraft({ ...tool, digest: 'other' }), false)
  assert.equal(panel.inDraft({ ...tool, ref: { ...tool.ref, version: 4 } }), false)
  await panel.accept(tool)
  await panel.accept(skill)
  assert.equal(lookups, 1)
  assert.equal(picked, 0)
  panel.query.value = '手动改过的检索词'
  props.restoreEpoch++
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(lookups, 1)
  assert.equal(panel.query.value, '手动改过的检索词')
})

test('T67/T69 核对送审条件重绘同一稿时保留方案号，采纳新修订后再读最近方案', async (t) => {
  const { imports, mount } = visit(t, 'agents/edit/helper/first')
  imports['composables/useOperation'] = { useOperation }
  imports['utils/request/platform'] = { can: () => true, requestId }
  let revision = 2
  const props = reactive({ kind: 'agent', draft: { agentId: 'helper', draftId: 'first', revision } })
  imports[root + 'client'] = {
    async readCreation(creationId: string) {
      return {
        creationId,
        kind: 'agent',
        state: 'completed',
        goal: '核对门店库存',
        forbidden: '不能下单',
        revision: revision + 2,
        draft: { agentId: 'helper', draftId: 'first', revision },
      }
    },
  }
  const events: unknown[][] = []
  const panel = await mount(root + 'components/CreationPanel/index', props, (...args: unknown[]) =>
    events.push(args),
  )
  panel.key.value = 'original'
  await panel.restore()
  assert.equal(panel.restoreEpoch.value, 1)
  panel.plan.value = { planId: 'current' }
  props.draft = { ...props.draft }
  assert.equal(panel.plan.value?.planId, 'current')
  revision++
  await panel.dependencyAccepted(revision)
  assert.deepEqual(events, [['refresh']])
  assert.equal(panel.plan.value, undefined)
  assert.equal(panel.restoreEpoch.value, 2)
  props.draft = { ...props.draft, revision }
  assert.equal(panel.draftMoved.value, false)
})
