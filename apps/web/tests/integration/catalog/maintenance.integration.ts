import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { shallowRef } from 'vue'
import * as contracts from '@mira/contracts/catalog-maintenance'
import { explain, PlatformError, requestId } from '../../../src/utils/request/platform.ts'
import { useOperation } from '../../../src/composables/useOperation.ts'
import * as assets from '../../../src/modules/resources/catalog/assets.ts'
import { deferred, visit, type Row } from '../../helpers/studio.ts'
import { renderView } from '../../helpers/vue.ts'

const catalog = 'modules/resources/catalog/'
function workspace(t: TestContext, rights: string[], run: (url: string, body: Row) => unknown) {
  const tools = visit(t, 'catalog')
  const { calls, imports, browser, read } = tools
  Object.assign(browser, { confirm: () => true })
  imports['utils/request/platform'] = {
    principal: shallowRef({ actor: 'editor', space: 'sales' }),
    requestId,
    explain,
    PlatformError,
    can: (permission: string) => rights.includes(permission),
    async post(url: string, body: Row) {
      calls.push({ url, body })
      return run(url, body)
    },
  }
  imports['composables/useOperation'] = { useOperation }
  imports['@mira/contracts/catalog-maintenance'] = contracts
  imports['composables/useLatest'] = read('composables/useLatest.ts')
  imports['modules/resources/authoring/public'] = {
    ...read('modules/resources/authoring/composables/useResourceAction.ts'),
    ...read('modules/resources/authoring/composables/useExpiration.ts'),
  }
  imports[catalog + 'assets'] = assets
  imports[catalog + 'client'] = read(catalog + 'client.ts')
  imports['modules/workbench/agent/client'] = read('modules/workbench/agent/client.ts')
  return tools
}
const first = {
  term: '可售',
  definition: '企业可售',
  scope: 'enterprise',
  revision: 1,
  state: 'active',
  ambiguous: true,
}
const second = { ...first, scope: 'space', definition: '含在途' }
const target = { kind: 'skill', id: 'stock', version: 2 }
const review = { sourceRevision: 3, sourceTitle: '盘点', revision: 0 }
const emptyOffers = { items: [], totals: { inbound: 0, sent: 0, pending: 0 } }

test('资源广场默认停留在收到的资源，空列表与手动刷新不切换标签', async (t) => {
  const { mount } = workspace(t, ['catalog.list', 'catalog.review'], () => emptyOffers)
  const page = await mount(catalog + 'pages/platform/index')
  assert.equal(page.op.error, '')
  assert.equal(page.tab.value, 'in')
  await page.open('review')
  await page.refresh()
  assert.equal(page.tab.value, 'review')
})

test('分发详情直接核对确切项，刷新时不能显示异空间或异版记录，返回列表从首页开始', async (t) => {
  const entry = {
    itemId: 'beyond',
    source: 'store',
    target: 'sales',
    author: 'creator',
    title: '复核',
    kind: 'skill',
    version: 2,
    revision: 2,
    mode: 'copy',
    state: 'approved',
    received: null,
    localId: null,
    digest: 'a'.repeat(64),
    expiresMs: Date.now() + 60000,
    portable: ['references/note.md'],
  }
  const { mount, current, calls } = workspace(t, ['catalog.list'], (_url, body) =>
    body.itemId ? { items: [{ ...entry }] } : emptyOffers,
  )
  current.value = 'catalog/in/beyond/2'
  const page = await mount(catalog + 'pages/platform/index')
  assert.equal(page.op.error, '')
  assert.deepEqual(page.items.value, [entry])
  assert.deepEqual(
    calls.map((c) => c.body),
    [{ itemId: 'beyond' }],
  )
  entry.target = 'another'
  await page.refresh()
  assert.ok(page.op.error)
  assert.deepEqual(page.items.value, [])
  entry.target = 'sales'
  entry.version = 3
  await page.refresh()
  assert.ok(page.op.error)
  assert.deepEqual(page.items.value, [])
  await page.open('in')
  assert.equal(page.op.error, '')
  assert.deepEqual(calls.at(-1)?.body, { view: 'in' })
})

test('分发目录分标签分页，逐项核对许可后才可批准，修订变化时保留阻断', async (t) => {
  const records = Array.from({ length: 51 }, (_, index) => ({
    itemId: 'offer' + index,
    source: 'sales',
    target: 'store',
    author: 'creator',
    title: '复核',
    kind: 'skill',
    version: 1,
    revision: 1,
    mode: 'copy',
    state: 'pending',
    received: null,
    localId: null,
    digest: 'a'.repeat(64),
    expiresMs: Date.now() + 60000,
  }))
  const totals = { inbound: 0, sent: 51, pending: 51 }
  let revision = 2
  const { mount, calls } = workspace(t, ['catalog.list', 'catalog.review'], (url, body) => {
    assert.equal(url, '/api/v1/catalog/list')
    if (body.itemId) return { items: [{ ...records[50], revision, portable: ['references/note.md'] }] }
    if (body.view === 'in') return { items: [], totals }
    assert.equal(body.view, 'review')
    return body.after
      ? { items: records.slice(50), totals }
      : { items: records.slice(0, 50), next: 'offer49', totals }
  })
  const page = await mount(catalog + 'pages/platform/index')
  assert.equal(page.items.value.length, 0)
  assert.deepEqual(page.totals.value, totals)
  await page.open('review')
  assert.equal(page.items.value.length, 50)
  await page.more()
  assert.equal(page.cursor.value, undefined)
  assert.equal(page.items.value.length, 51)
  const item = page.items.value[50]
  assert.ok(page.scopeIssue(item))
  await page.decide(item, 'approved')
  assert.deepEqual(
    calls.map((c) => c.body),
    [{ view: 'in' }, { view: 'review' }, { view: 'review', after: 'offer49' }],
  )
  await page.inspectScope(item)
  assert.ok(page.scopeIssue(item))
  assert.match(page.op.error, /已变化/)
  revision = 1
  await page.inspectScope(item)
  assert.equal(page.op.error, '')
  assert.equal(page.scopeIssue(item), false)
  assert.deepEqual(assets.copyScope(item), ['SKILL.md', 'references/note.md'])
  assert.deepEqual(calls.at(-1)?.body, { itemId: 'offer50' })
})

test('T72 空间管理员只改空间别名，断线后复核原单，两个编辑器独立保护离开', async (t) => {
  let retry = false
  const { mount, calls, studio } = workspace(
    t,
    ['capabilities.aliases', 'capabilities.reviewDescription', 'capabilities.describe'],
    (url, body) => {
      if (body.action === 'list') return { items: [first, second] }
      if (body.action === 'read') return review
      assert.equal(url, '/api/v1/capabilities/terms')
      if (!retry) {
        retry = true
        throw new TypeError('interrupt')
      }
      return { scope: 'space', term: '可售', revision: 2, state: 'active' }
    },
  )
  const page = await mount(catalog + 'components/TermEditor/index')
  const editor = await mount(catalog + 'components/DescriptionReview/index', { target })
  await page.refresh()
  page.edit('enterprise', first)
  assert.equal(page.editing.value, undefined)
  page.edit('space', second)
  page.reason.value = '修正范围'
  page.definition.value = '不含在途'
  assert.ok(studio.ui.dirty)
  await editor.refresh()
  editor.title.value = '盘点说明'
  await page.change('save')
  assert.ok(page.op.key)
  assert.equal(calls.length, 3)
  await page.op.retry()
  assert.deepEqual(calls[3].body, { ...calls[2].body, lookupOnly: true })
  assert.deepEqual(calls[2].body, {
    action: 'save',
    requestId: calls[2].body.requestId,
    scope: 'space',
    expectedRevision: 1,
    term: '可售',
    definition: '不含在途',
    reason: '修正范围',
  })
  assert.equal(page.op.key, undefined)
  assert.ok(studio.ui.dirty)
  editor.close()
  assert.equal(studio.ui.dirty, false)
})

test('描述提议仅在查到原回执后刷新，不把缺失修订的响应当作成功', async (t) => {
  const { mount, calls } = workspace(
    t,
    ['capabilities.describe', 'capabilities.reviewDescription'],
    (_url, body) => {
      if (body.action === 'read') return review
      return body.lookupOnly ? { revision: 1, state: 'pending' } : { state: 'pending' }
    },
  )
  const page = await mount(catalog + 'components/DescriptionReview/index', { target })
  await page.refresh()
  page.title.value = '核对可售数量'
  page.reason.value = '补充范围'
  await page.change('propose')
  assert.equal(page.op.key, calls[1].body.requestId)
  assert.equal(page.op.success, '')
  await page.op.retry()
  assert.equal('lookupOnly' in calls[1].body, false)
  assert.deepEqual(calls[2].body, { ...calls[1].body, lookupOnly: true })
  assert.deepEqual(calls[3], calls[0])
  assert.equal(page.op.key, undefined)
})

test('T72 提议者不能复核，审阅时撤权移除旧摘要和旧决定', async (t) => {
  let own = true
  const events: unknown[] = []
  const { mount, calls } = workspace(
    t,
    ['capabilities.describe', 'capabilities.reviewDescription'],
    (_url, body) => {
      if (body.action === 'read')
        return {
          ...review,
          revision: 3,
          review: { title: '查可售', reason: '说明用途', own, state: 'pending' },
        }
      throw new PlatformError(404, 'NOT_VISIBLE')
    },
  )
  const page = await mount(catalog + 'components/DescriptionReview/index', { target }, (event: string) =>
    events.push(event),
  )
  await page.refresh()
  page.reason.value = '申请人'
  await page.change('approve')
  assert.equal(calls.length, 1)
  own = false
  await page.refresh()
  page.reason.value = '待核对'
  await page.change('approve')
  assert.equal(calls.length, 3)
  assert.equal(calls[2].body.sourceRevision, 3)
  assert.equal(calls[2].body.expectedRevision, 3)
  assert.equal(page.current.value, undefined)
  assert.ok(events.includes('unavailable'))
})

test('T72 运维只提交可见修订和原因，不向修复命令传入租户或来源范围', async (t) => {
  const status = {
    revision: 4,
    backlog: 2,
    invalid: 1,
    missing: 2,
    duplicates: 0,
    processed: 0,
    cleaned: 0,
    watermark: 1,
    head: 3,
    checkedMs: 12345,
    costE8: 0,
  }
  const { mount, calls } = workspace(t, ['capabilities.repair'], (url, body) => {
    assert.equal(url, '/api/v1/capabilities/repair')
    if (body.action === 'status') return status
    if (!body.lookupOnly) throw new TypeError('offline')
    return { ...status, backlog: 0, invalid: 0, processed: 2, cleaned: 1 }
  })
  const health = catalog + 'components/CatalogHealth/index'
  const panel = await mount(health, { showHealth: false })
  assert.equal(calls.length, 0)
  panel.unmount()
  const page = await mount(health, { showHealth: true })
  assert.deepEqual(calls[0].body, { action: 'status' })
  assert.equal(page.status.value.backlog, 2)
  await page.repair()
  assert.equal(calls.length, 1)
  page.reason.value = '补齐来源增量'
  await page.repair()
  assert.deepEqual(calls[1].body, {
    action: 'rebuild',
    expectedRevision: 4,
    reason: '补齐来源增量',
    requestId: calls[1].body.requestId,
  })
  assert.equal(page.op.key, calls[1].body.requestId)
  await page.op.retry()
  assert.deepEqual(calls[2].body, { ...calls[1].body, lookupOnly: true })
  assert.equal(page.status.value.cleaned, 1)
  assert.equal(page.status.value.backlog, 0)
})

const match = 'modules/workbench/agent/components/MatchFeedback/index'
const tool = { kind: 'tool', id: 'available', version: 2, serviceId: 'stock', serviceVersion: 3 }
const plan = {
  planId: 'plan-1',
  creationId: 'creation-1',
  revision: 2,
  costE8: 14,
  requirements: {
    items: [
      { id: 'stock', object: '可售库存' },
      { id: 'expiry', object: '保质期' },
    ],
  },
  selections: [{ requirementId: 'stock', ref: tool, title: '可售库存', digest: 'stock-digest' }],
  gaps: [{ requirementId: 'expiry', expectedKind: 'tool' }],
}
const summary = { planId: plan.planId, revision: plan.revision, unmet: 1, estimatedE8: 14, items: [] }

test('T72 反馈绑定批次、确切建议和版本，未知结果按原号核对后不再提交', async (t) => {
  let attempts = 0
  const events: string[] = []
  const { mount, calls } = workspace(t, ['creation.feedback'], (url, body) => {
    assert.equal(url, '/api/v1/creation/feedback')
    if (body.action === 'list') return summary
    if (++attempts === 1) throw new TypeError('timeout')
    if (attempts === 3) throw new PlatformError(409, 'DELIVERY_UNKNOWN')
    if (attempts === 4) throw new PlatformError(409, 'BAD_RESPONSE')
    return {
      planId: attempts === 2 ? 'wrong-plan' : plan.planId,
      revision: plan.revision,
      requirementId: 'stock',
      kind: 'tool',
      reason: 'scope',
    }
  })
  const page = await mount(match, { plan }, (event: string) => events.push(event))
  assert.equal(calls.length, 0)
  await page.refresh()
  const form = renderView(match, page)
  const sending = page.record('scope')
  const locked = await form()
  await sending
  assert.doesNotMatch(locked, /<BaseSelect\b/)
  assert.ok(locked.includes('可售库存'))
  assert.ok(page.op.key)
  assert.equal(page.page.value, undefined)
  for (let index = 2; index <= 5; index++) {
    await page.op.retry()
    assert.deepEqual(calls[index].body, { ...calls[1].body, lookupOnly: true })
    assert.deepEqual(events, [])
    if (index < 5) {
      assert.ok(page.op.key)
      assert.equal(page.page.value, undefined)
      assert.equal(page.op.success, '')
    }
  }
  assert.deepEqual(calls[1].body, {
    action: 'record',
    creationId: plan.creationId,
    planId: plan.planId,
    expectedRevision: plan.revision,
    requestId: calls[1].body.requestId,
    requirementId: 'stock',
    ref: tool,
    digest: 'stock-digest',
    reason: 'scope',
  })
  assert.equal(page.prior.value.reason, 'scope')
  await page.record('fields')
  assert.equal(calls.length, 6)
})

test('T72 无权限不读反馈，回执串批拒绝，缺项撤权后移除当批反馈', async (t) => {
  const rights: string[] = []
  let wrong = true
  const events: string[] = []
  const { mount, calls } = workspace(t, rights, (_url, body) => {
    if (body.action === 'list') return wrong ? { ...summary, planId: 'other' } : summary
    throw new PlatformError(404, 'NOT_VISIBLE')
  })
  const view = await mount(match, { plan }, (event: string) => events.push(event))
  await view.refresh()
  assert.equal(calls.length, 0)
  rights.push('creation.feedback')
  await view.refresh()
  assert.equal(view.page.value, undefined)
  wrong = false
  await view.refresh()
  view.selected.value = 'expiry:tool'
  await view.record('missed')
  const { body } = calls.at(-1)!
  assert.equal(body.expectedKind, 'tool')
  assert.equal(body.requirementId, 'expiry')
  assert.ok(!('ref' in body) && !('digest' in body))
  assert.equal(view.page.value, undefined)
  assert.deepEqual(events, ['unavailable'])
})

test('T72 反馈待核期间撤权，不再发查询并移除失权方案', async (t) => {
  const rights = ['creation.feedback']
  const events: string[] = []
  const { mount, calls } = workspace(t, rights, (_url, body) => {
    if (body.action === 'list') return summary
    throw new PlatformError(409, 'DELIVERY_UNKNOWN')
  })
  const page = await mount(match, { plan }, (event: string) => events.push(event))
  await page.refresh()
  await page.record('scope')
  assert.ok(page.op.key)
  assert.deepEqual(events, [])
  rights.pop()
  await page.op.retry()
  assert.equal(calls.length, 2)
  assert.deepEqual(events, ['unavailable'])
  assert.equal(page.op.key, undefined)
  assert.equal(page.page.value, undefined)
})

test('T72 逐项核准保留各自原号，断线续核不重交已完成项，及时清除失权明细', async (t) => {
  const items = Array.from({ length: 4 }, (_, i) => ({
    capabilityId: String(i).repeat(64),
    ref: { kind: 'soul', id: 'role-' + i, version: i + 1 },
    sourceTitle: '原角色' + i,
    sourceRevision: 1,
    title: '新角色' + i,
    revision: 3,
    reason: '以发布版为准',
  }))
  let attempts = 0
  const { mount, calls } = workspace(
    t,
    ['capabilities.reviewDescription', 'capabilities.describe'],
    (_url, body) => {
      if (body.action === 'pending') return { items }
      if (body.ref.id === 'role-1') {
        if (++attempts === 1) throw new TypeError('interrupt')
        if (attempts === 2) throw new PlatformError(409, 'DELIVERY_UNKNOWN')
        if (attempts === 3) throw new PlatformError(409, 'BAD_RESPONSE')
      }
      if (body.ref.id === 'role-2') throw new PlatformError(404, 'NOT_VISIBLE')
      if (body.ref.id === 'role-3') throw new PlatformError(409, 'REVISION_CONFLICT')
      return { revision: 4, state: 'approved' }
    },
  )
  const view = await mount(catalog + 'components/ReviewQueue/index')
  const select = () => {
    view.selected.value = items.map((item) => item.capabilityId)
    view.reason.value = '与来源一致'
  }
  await view.refresh({ mine: true, kind: 'soul' })
  select()
  await view.decide('approve')
  assert.equal(calls.length, 1)
  await view.refresh({ mine: false, kind: 'soul' })
  select()
  await view.decide('approve')
  assert.ok(view.op.key)
  assert.equal(view.page.value, undefined)
  for (const count of [2, 3]) {
    await view.op.retry()
    assert.ok(view.op.key)
    assert.equal(view.op.success, '')
    assert.equal(attempts, count)
  }
  await view.op.retry()
  const writes = calls.filter((row) => row.body.action === 'approve').map((row) => row.body)
  assert.equal(new Set(writes.map((row) => row.requestId)).size, 4)
  assert.deepEqual(
    writes.map((row) => row.ref.id),
    ['role-0', 'role-1', 'role-1', 'role-1', 'role-1', 'role-2', 'role-3'],
  )
  assert.deepEqual(writes.slice(2, 5), Array(3).fill({ ...writes[1], lookupOnly: true }))
  assert.deepEqual(
    writes.map((body) => 'lookupOnly' in body),
    [false, false, true, true, true, false, false],
  )
  assert.equal(view.op.key, undefined)
  assert.equal(view.result.value, '已核准 2 条，修订冲突 1 条，权限或来源变化 1 条。')
})

async function sending(t: TestContext, path: string, kinds = ['skill', 'soul']) {
  const item: assets.Asset = {
    id: 'stock',
    title: '盘点',
    author: 'editor',
    state: 'published',
    revision: 1,
    imported: false,
    digest: 'a'.repeat(64),
  }
  const skills = [3, 2].map((revision) => ({ ...item, revision }))
  const rights = [
    'catalog.list',
    'catalog.submit',
    'spaces.list',
    ...kinds.flatMap((kind) => ['list', 'grant', 'read', 'copy'].map((right) => kind + 's.' + right)),
  ]
  const { mount, current, calls, browser, imports } = workspace(t, rights, (url, body) => {
    switch (url) {
      case '/api/v1/catalog/list':
        return emptyOffers
      case '/api/v1/skills/list':
        return { items: skills }
      case '/api/v1/souls/list':
        return { items: [item] }
      case '/api/v1/spaces/list':
        return { items: [{ name: '门店', spaceId: 'store', state: 'active' }] }
      case '/api/v1/skills/read':
        assert.equal(body.view, 'files')
        return { revision: body.version, state: 'published', files: [{ name: 'note.md' }] }
      case '/api/v1/catalog/submit':
        return { itemId: 'sent', digest: item.digest, revision: 1 }
      default:
        throw Error('未登记调用 ' + url)
    }
  })
  current.value = path
  const page = await mount(catalog + 'pages/platform/index')
  assert.equal(page.op.error, '')
  const submit = async () => {
    page.target.value = 'store'
    page.expires.value = '2099-01-01T00:00'
    await page.submit()
    return calls.filter((call) => call.url.endsWith('/submit')).map((call) => call.body)
  }
  return { page, skills, browser, submit, api: imports['utils/request/platform'] }
}

test('分发链接版本已失效时不替换成其他版本或同名角色', async (t) => {
  const { page, submit } = await sending(t, 'catalog/skill/stock/1')
  assert.deepEqual(await submit(), [])
  assert.equal(page.selected.value, '')
  assert.equal(page.active.value, undefined)
  assert.match(page.issue.value, /重新选择/)
})

test('指定类型无权分发时不切换为同标识的其他类型，明确重选后才可提交', async (t) => {
  const { page, submit } = await sending(t, 'catalog/skill/stock/1', ['soul'])
  assert.equal(page.kind.value, 'skill')
  assert.equal(page.selected.value, '')
  assert.match(page.issue.value, /重新选择/)
  assert.deepEqual(await submit(), [])
  page.choose('kind', 'soul')
  assert.equal(page.selected.value, '')
  page.choose('version', 'stock/1')
  assert.equal(page.unavailable.value, '')
  assert.equal(page.target.value, '')
  const [sent] = await submit()
  assert.equal(sent.kind, 'soul')
  assert.equal(sent.version, 1)
})

test('普通分发入口默认选择可用类型，确切版本与手动选择在刷新和返回时保持一致', async (t) => {
  const ordinary = await sending(t, 'catalog', ['soul'])
  await ordinary.page.open('send')
  assert.equal(ordinary.page.kind.value, 'soul')
  assert.equal(ordinary.page.selected.value, 'stock/1')
  const { page, skills, submit } = await sending(t, 'catalog/skill/stock/2')
  assert.equal(page.active.value.revision, 2)
  page.choose('version', 'stock/3')
  await page.refresh()
  assert.equal(page.active.value.revision, 3)
  await page.open('out')
  await page.open('send')
  assert.equal(page.active.value.revision, 3)
  skills.shift()
  await page.refresh()
  assert.equal(page.selected.value, '')
  assert.match(page.issue.value, /重新选择/)
  await page.open('out')
  await page.open('send')
  assert.equal(page.active.value, undefined)
  assert.deepEqual(await submit(), [])
})

test('分发换版取消时保留原单，确认后重新选择目标、期限、交付方式和复制范围', async (t) => {
  const { page, browser, submit } = await sending(t, 'catalog/skill/stock/2')
  page.target.value = 'store'
  page.expires.value = '2099-01-01T00:00'
  page.mode.value = 'copy'
  await page.inspect()
  page.portable.value = [...page.files.value]
  assert.deepEqual(page.portable.value, ['note.md'])
  Object.assign(browser, { confirm: () => false })
  page.choose('version', 'stock/3')
  assert.equal(page.selected.value, 'stock/2')
  assert.equal(page.active.value.revision, 2)
  assert.equal(page.target.value, 'store')
  assert.deepEqual(page.portable.value, ['note.md'])
  Object.assign(browser, { confirm: () => true })
  page.choose('version', 'stock/3')
  assert.equal(page.target.value, '')
  assert.equal(page.expires.value, '')
  assert.equal(page.mode.value, 'reference')
  assert.deepEqual(page.portable.value, [])
  assert.deepEqual(page.files.value, [])
  assert.equal(page.loaded.value, false)
  assert.match(page.issue.value, /目标空间/)
  const [sent] = await submit()
  assert.equal(sent.version, 3)
  assert.deepEqual(sent.portable, [])
})

test('分发申请提交中和待核时只展示原授权范围，明确退回后恢复原表单', async (t) => {
  const { page, submit, api } = await sending(t, 'catalog/skill/stock/2')
  const form = renderView(catalog + 'pages/platform/index', page)
  page.mode.value = 'copy'
  await page.inspect()
  page.portable.value = ['note.md']
  const response = deferred<void>()
  const bodies: Row[] = []
  api.post = async (_url: string, body: Row) => {
    bodies.push(body)
    if (bodies.length === 1) return response.promise
    if (bodies.length === 2) throw new PlatformError(409, 'DELIVERY_UNKNOWN')
    throw new PlatformError(409, 'REVISION_CONFLICT')
  }
  const first = submit()
  async function locked() {
    const html = await form()
    assert.doesNotMatch(html, /<(BaseSelect|NInput|NCheckbox|NRadio)\b/)
    for (const text of [
      '技能「盘点」',
      '版本 2',
      '门店',
      '独立副本',
      '2099-01-01',
      'SKILL.md、note.md',
      page.op.reason,
    ])
      assert.ok(html.includes(text), text)
  }
  await locked()
  response.reject(new TypeError('offline'))
  await first
  assert.ok(page.op.key)
  await locked()
  await page.op.retry()
  assert.equal(page.op.key, bodies[0].requestId)
  await locked()
  await page.op.retry()
  assert.deepEqual(bodies.slice(1), Array(2).fill({ ...bodies[0], lookupOnly: true }))
  assert.equal(page.op.key, undefined)
  const html = await form()
  assert.match(html, /<BaseSelect\b/)
  assert.match(html, /<NCheckbox\b/)
  assert.equal(page.target.value, 'store')
  assert.equal(page.expires.value, '2099-01-01T00:00')
  assert.equal(page.mode.value, 'copy')
  assert.deepEqual(page.portable.value, ['note.md'])
})

test('分发提交、审核、撤回与接收缺少有效回执时同一地址只查原单，确认后才刷新', async (t) => {
  const item = {
    itemId: 'offer',
    digest: 'a'.repeat(64),
    revision: 1,
    mode: 'reference',
    expiresMs: Date.now() + 60000,
  }
  for (const action of ['submit', 'approved', 'rejected', 'withdrawn', 'accept']) {
    const { page, api, submit } = await sending(t, 'catalog/skill/stock/2')
    const attempts: Row[] = []
    const operation =
      action === 'withdrawn' ? 'withdraw' : ['approved', 'rejected'].includes(action) ? 'review' : action
    api.post = async (url: string, body: Row) => {
      if (url === '/api/v1/catalog/list') return emptyOffers
      attempts.push({ url, body })
      if (attempts.length === 1) return {}
      if (attempts.length === 2) throw new PlatformError(409, 'DELIVERY_UNKNOWN')
      if (action === 'submit') return item
      if (action === 'accept')
        return { mode: item.mode, localId: 'local', state: 'installed', transferId: 'transfer' }
      return { itemId: item.itemId, state: action, revision: 2 }
    }
    if (action === 'submit') await submit()
    else if (action === 'accept') await page.accept(item)
    else await page.decide(item, action)
    const { url, body } = attempts[0]
    assert.equal(url, '/api/v1/catalog/' + operation)
    assert.equal('lookupOnly' in body, false)
    assert.equal(page.op.key, body.requestId)
    await page.op.retry()
    assert.equal(page.op.success, '')
    assert.equal(page.op.key, body.requestId)
    await page.op.retry()
    assert.deepEqual(attempts.slice(1), Array(2).fill({ url, body: { ...body, lookupOnly: true } }))
    assert.equal(page.op.key, undefined)
    assert.ok(page.op.success)
  }
})
