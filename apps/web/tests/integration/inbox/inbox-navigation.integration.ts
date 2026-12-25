import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import * as vue from 'vue'
import { visit, type Row } from '../../helpers/studio.ts'

test('发布审核使用刷新后的指派人，转交后收起，申请人可查看处理结果', async (t) => {
  const request = {
    id: 'R',
    status: 'pending',
    assigned: 'me',
    user: 'author',
  }
  const { state, mount } = visit(t, 'reviews/R', {}, [request])
  const page = await mount('modules/management/reviews/index')
  assert.equal(page.chosen.value.id, 'R')
  state.value.team.reviews[0].assigned = 'new'
  await vue.nextTick()
  assert.equal(page.missing.value, true)
  assert.equal(page.chosen.value, undefined)
  const own = await visit(t, 'reviews/R', {}, [{ ...request, user: 'me', status: 'approved' }]).mount(
    'modules/management/reviews/index',
  )
  assert.equal(own.tab.value, '我的申请')
  assert.equal(own.chosen.value.status, 'approved')
})

test('共享申请仅可定位本团队待审项，失去权限后不能沿用旧正文', async (t) => {
  const row = {
    team: 'A',
    id: 'C',
    user: 'author',
    status: 'pending',
    kind: 'skill',
  }
  const { state, mount } = visit(t, 'catalog/review/C', [row])
  const page = await mount('modules/resources/catalog/index')
  assert.equal(page.picked.value.id, 'C')
  state.value.role = 'member'
  await setImmediate()
  assert.equal(page.missing.value, true)
  assert.equal(page.picked.value, undefined)
  const cross = await visit(t, 'catalog/review/C', [{ ...row, team: 'B' }]).mount(
    'modules/resources/catalog/index',
  )
  assert.equal(cross.missing.value, true)
})

test('数字员工区分内部事项、计划和交付，收件人无需员工名册权限', async (t) => {
  const board = {
    current: 'E',
    roster: [{ id: 'E', manage: true, abilities: [], status: 'active' }],
    cases: [{ id: 'C' }],
    trials: [{ id: 'T' }],
    plans: [{ id: 'P' }],
    deliveries: [{ id: 'D' }, { id: 'other' }],
  }
  for (const [route, mode] of [
    ['case/C', 'case'],
    ['case/T', 'trial'],
    ['plan/P', 'plan'],
  ]) {
    const page = await visit(t, 'staff/E/A/' + route, board).mount('modules/workbench/staff/index')
    assert.equal(page.modal.value, mode)
    assert.equal(page.detail.value || page.plan.value.id, route.split('/')[1])
    page.close()
    await page.load()
    assert.equal(page.modal.value, '')
  }
  const recipient = visit(t, 'staff//A/delivery/D', {
    ...board,
    current: '',
    roster: [],
  })
  const received = await recipient.mount('modules/workbench/staff/index')
  assert.deepEqual(
    received.deliveries.value.map((d: Row) => d.id),
    ['D'],
  )
  assert.equal(received.modal.value, '')
  assert.deepEqual(
    recipient.calls.map((c) => c.op),
    ['board'],
  )
  for (const path of ['staff//A/delivery/C', 'staff/E/B/case/C', 'staff/E/A/plan/C']) {
    const page = await visit(t, path, board).mount('modules/workbench/staff/index')
    assert.equal(page.missing.value, true, path)
    assert.equal(page.modal.value, '')
  }
})

test('反馈可单独展示已读通知，抽查按样本选择助手，副本授权改变即收起', async (t) => {
  const review = {
    id: 'S',
    agent: 'second',
    canRead: true,
    canReview: true,
    accessStamp: 'approved',
  }
  const board = {
    notices: [{ id: 'N', read: true }, { id: 'other' }],
    issues: [{ id: 'I', manage: true }],
    reviews: [review],
  }
  const notice = await visit(t, 'quality/feedback/N', board).mount('modules/management/quality/index')
  assert.deepEqual(
    notice.notices.value.map((n: Row) => n.id),
    ['N'],
  )
  const feedback = await visit(t, 'quality/feedback/I', board).mount('modules/management/quality/index')
  assert.equal(feedback.focusIssue.value, 'I')
  const { calls, mount } = visit(t, 'quality/review/S', board)
  const page = await mount('modules/management/quality/index')
  assert.equal(page.agent.value, 'second')
  assert.deepEqual(
    calls.map((c) => c.agent),
    ['', 'second'],
  )
  const props = vue.reactive({
    reviews: [{ ...review }],
    initial: 'S',
    policy: {},
    agent: { id: 'second' },
  })
  const child = await mount('modules/management/quality/components/QualityReviews/index', props, page.deny)
  assert.equal(child.source.value.answer, '获准回答')
  props.reviews = [{ ...review, accessStamp: 'new' }]
  await vue.nextTick()
  assert.equal(child.source.value, undefined)
  assert.equal(page.missing.value, true)
})

test('接入授权、迁移和独立调价审批各自锁定所选业务记录', async (t) => {
  const grant = {
    id: 'G',
    app: 'app',
    state: 'pending',
    principal: 'wang',
    requested: [],
  }
  const view = {
    review: true,
    members: [],
    receipts: [{ id: 'R', status: 'pending', code: 'A' }, { id: 'other' }],
    space: {
      apps: [{ id: 'app', owner: 'other' }],
      grants: [grant],
      current: 2,
    },
    previews: [{ id: 'G', status: '待审批' }],
  }
  const page = await visit(t, 'gateway/grants/G', view).mount('modules/management/gateway/index')
  assert.equal(page.panel.value.mode, 'review')
  assert.equal(page.panel.value.grant.id, 'G')
  page.closePanel()
  await page.run()
  assert.equal(page.panel.value, undefined)
  view.space.apps[0].owner = 'me'
  grant.state = 'active'
  view.previews[0].status = '生效中'
  const migration = await visit(t, 'gateway/versions/G', view).mount('modules/management/gateway/index')
  assert.equal(migration.tab.value, 'versions')
  assert.equal(migration.migrations.value[0].id, 'G')
  const order = await visit(t, 'gateway/orders/R', {
    ...view,
    space: { grants: [], apps: [] },
  }).mount('modules/management/gateway/index')
  assert.equal(order.tab.value, 'orders')
  assert.deepEqual(
    order.receipts.value.map((r: Row) => r.id),
    ['R'],
  )
  const gone = await visit(t, 'gateway/orders/G', view).mount('modules/management/gateway/index')
  assert.equal(gone.missing.value, true)
})

test('处理动作沿用链接所指记录，关闭后不会再次执行或修改浏览历史', async (t) => {
  const rows = [
    { id: 'other', due: 1 },
    { id: 'requested', due: 1 },
  ]
  const tasks = visit(t, 'tasks/review/requested', {
    approvals: rows,
    jobs: [],
    items: [],
  })
  const page = await tasks.mount('modules/workbench/tasks/index')
  await page.detail.update('approve')
  await page.detail.update('approve')
  await page.load()
  assert.deepEqual(
    tasks.calls.filter((call) => call.op === 'approve').map((call) => call.id),
    ['requested'],
  )
  assert.equal(page.picked.value, undefined)
  assert.equal(tasks.current.value, 'tasks/review/requested')

  const reviews = visit(
    t,
    'reviews/requested',
    {},
    rows.map((r) => ({ ...r, assigned: 'me', status: 'pending' })),
  )
  const release = await reviews.mount('modules/management/reviews/index')
  release.note.value = '请再试跑'
  await release.decide('rejected')
  assert.equal(reviews.calls[0].op, 'review.decide')
  assert.equal(reviews.calls[0].id, 'requested')
  assert.equal(release.modal.value, '')

  const catalog = visit(
    t,
    'catalog/review/requested',
    rows.map((r) => ({ ...r, team: 'A', status: 'pending' })),
  )
  const sharing = await catalog.mount('modules/resources/catalog/index')
  sharing.reason.value = '请核实共享范围'
  await sharing.decide('rejected')
  assert.equal(catalog.calls.find((call) => call.op === 'catalog.decide')?.id, 'requested')
  assert.equal(sharing.modal.value, '')
})

test('请求途中切换账号、团队或后退，迟到的原记录不会重新打开', async (t) => {
  for (const change of ['account', 'team', 'back']) {
    const visitPage = visit(t, 'catalog/review/C', [])
    let done!: (value: Row[]) => void
    const response = new Promise<Row[]>((resolve) => {
      done = resolve
    })
    visitPage.studio.api = async () => response
    const page = await visitPage.mount('modules/resources/catalog/index')
    if (change === 'account') visitPage.state.value.me.id = 'new-user'
    if (change === 'team') visitPage.state.value.team.id = 'B'
    if (change === 'back') visitPage.current.value = 'home'
    done([{ id: 'C', team: 'A', status: 'pending', body: '旧正文' }])
    await setImmediate()
    assert.equal(page.picked.value, undefined)
    assert.deepEqual(page.items.value, [])
    assert.equal(page.missing.value, true)
  }
})

test('质量反馈转交后，原主管的旧链接不再展示内容', async (t) => {
  const board = {
    issues: [{ id: 'old', manage: true, assignee: 'me' }],
    notices: [],
  }
  const link = visit(t, 'quality/feedback/old', board)
  const page = await link.mount('modules/management/quality/index')
  assert.equal(page.focusIssue.value, 'old')
  board.issues[0].assignee = 'new'
  link.state.value.stamp = 'v2'
  await setImmediate()
  assert.equal(page.missing.value, true)
  assert.equal(page.board.value, undefined)
})

test('离开单条评审或脱敏副本授权改变后，迟到的依据不会显示', async (t) => {
  for (const reason of ['leave', 'revoked']) {
    const link = visit(t, 'quality/review/S', {})
    const item = {
      id: 'S',
      canRead: true,
      canReview: true,
      accessStamp: 'old',
    }
    const props = vue.reactive({
      reviews: [item],
      initial: 'S',
      policy: {},
      agent: { id: 'second' },
    })
    let complete!: (value: Row) => void
    const response = new Promise<Row>((resolve) => {
      complete = resolve
    })
    link.studio.api = async () => response
    const page = await link.mount('modules/management/quality/components/QualityReviews/index', props)
    if (reason === 'leave') props.initial = ''
    else props.reviews = [{ ...item, accessStamp: 'new' }]
    complete({ runId: 'S', accessStamp: 'old', answer: '原授权内容' })
    await setImmediate()
    assert.equal(page.source.value, undefined)
    assert.equal(page.key.value, '')
  }
})

test('知识文档只留历史记录，不能出现在广场上架、审核入口和新贡献类型', async (t) => {
  const legacy = {
    team: 'A',
    teamName: '来源',
    id: 'old',
    user: 'author',
    status: 'approved',
    kind: 'knowledge',
    name: '旧版共享记录',
    description: '停止分发',
    historyOnly: true,
  }
  const inbox = await visit(t, 'catalog/review/old', [{ ...legacy, status: 'pending' }]).mount(
    'modules/resources/catalog/index',
  )
  assert.equal(inbox.missing.value, true)
  const page = await visit(t, 'catalog', [legacy]).mount('modules/resources/catalog/index')
  assert.equal(page.results.value.length, 0)
  assert.ok(!Object.hasOwn(page.activeTypes, 'knowledge'))
  page.choose('团队记录')
  assert.equal(page.results.value.length, 1)
  assert.ok(Object.hasOwn(page.filterTypes.value, 'knowledge'))
})
