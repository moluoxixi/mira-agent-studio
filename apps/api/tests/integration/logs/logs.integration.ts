import { logTables } from '../../../src/infrastructure/storage/tables.ts'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { AppError, uid, fingerprint } from '../../../src/domain/core.ts'
import { businessApi, recoverOperations } from '../../../src/modules/operations/operations.ts'
import { gatewayTableKey } from '../../../src/modules/gateway/gateway.ts'
import { getSpace, saveSpace, gatewayEvent } from '../../../src/modules/gateway/gateway-data.ts'
import type { OperationRecord } from '@mira/domain/business'
import { records, projectRun } from '../../../src/modules/logs/records.ts'
import {
  emitEvent,
  initLogs,
  logGap,
  logRecovered,
  logSignals,
  logsApi,
} from '../../../src/modules/logs/logs.ts'
import {
  logCsv,
  logPath,
  type LogPage,
  type LogRow,
  type LogPolicy,
  type LogPreview,
  type LogBatch,
  type LogSettings,
  type LogInput,
} from '@mira/domain/logs'
import { span, telemetry } from '../../../src/infrastructure/telemetry/telemetry.ts'
import { beginCall, endCall, reserveCall, releaseReservation } from '../../../src/modules/billing/usage.ts'
import { charge, saveCharge, put } from '../../../src/modules/billing/billing-data.ts'
import type { Action, Run } from '@mira/domain/types'
import type { Model } from '@mira/contracts/models'
import type { Role } from '@mira/contracts/identity'
import { confirmTrialFixture } from '../../../../../tests/helpers/employee-trial.ts'

const marker = '仅测试正文-LOG-private-971'
const credential = 'sk-' + 'Z'.repeat(24)
const day = 86400000
const old = Date.now() - 40 * day
const model: Model = {
  id: 'local',
  name: '测试模型',
  provider: 'local',
  ready: true,
  context: 8000,
  inputPrice: 1,
  outputPrice: 2,
}
const open = (file = ':memory:') => {
  const db = new Store(file, () => [model])
  db.telemetry = undefined
  return db
}
const denied = (e: unknown) => e instanceof AppError && e.status === 403
const absent = (e: unknown) => e instanceof AppError && e.status === 404
function clean(value: unknown) {
  const body = JSON.stringify(value)
  for (const key of [marker, credential, 'checkResult', 'verification', 'Authorization', 'PRIVATE-ANSWER'])
    assert.ok(!body.includes(key), '发现不应写入日志的业务信息')
}
function fixture(t: TestContext, disk = false) {
  const dir = disk ? mkdtempSync(join(tmpdir(), 'mira-logs-')) : ''
  if (dir) t.diagnostic('本用例创建专属目录 ' + dir)
  const file = dir ? join(dir, 'test.sqlite') : ':memory:'
  let db = open(file)
  const user = db.onboard().user
  const [team, other] = db.profile(user).teams.map((t) => t.id)
  const space = () => db.space(user, team).team
  const agent = space().agents[0].id
  const act = (x: Action, as = user) => db.execute(as, { ...x, team }) as string
  function invite(role: Role = 'member') {
    const who = db.onboard().user
    act({ op: 'team.join', code: act({ op: 'invite', role }) }, who)
    return who
  }
  const call = <T = LogPage>(x: Action, as = user) => logsApi(db, as, { team, ...x }) as T
  const emit = (v: LogInput) => emitEvent(db, team, v)!
  const restart = () => {
    assert.ok(dir)
    db.db.close()
    db = open(file)
  }
  const run = (v: Partial<Run> = {}): Run => ({
    id: uid(),
    agentId: agent,
    agent: '门店助手',
    at: Date.now(),
    user,
    by: '测试',
    v: 1,
    rev: 1,
    model: model.name,
    modelId: 'local',
    status: 'done',
    ms: 11,
    tokens: 1,
    skills: [],
    mcp: [],
    ...v,
  })
  const policy = (p: Partial<LogPolicy> = {}): LogPolicy => ({
    kind: 'system',
    days: 10,
    mode: 'archive',
    level: 'info',
    version: 0,
    ...p,
  })
  const preview = (p: Partial<LogPolicy> = {}) => call<LogPreview>({ op: 'preview', policy: policy(p) })
  const apply = (preview: LogPreview, retryOf?: string) =>
    call<LogBatch>({ op: 'apply', ...preview, retryOf })
  t.after(() => {
    if (db.db.isOpen) db.db.close()
    if (dir) {
      assert.ok(dir.startsWith(join(tmpdir(), 'mira-logs-')))
      rmSync(dir, { recursive: true, force: true })
      assert.equal(existsSync(dir), false)
      t.diagnostic('已清理本用例专属目录 ' + dir)
    }
  })
  return {
    get db() {
      return db
    },
    user,
    agent,
    team,
    other,
    space,
    act,
    invite,
    call,
    emit,
    restart,
    run,
    policy,
    preview,
    apply,
  }
}

test('LOG-01/05：真实队列完成驳回、重试、批准和恢复，删除对话后重启仍能按原任务定位', async (t) => {
  const f = fixture(t, true),
    reviewer = f.invite('publisher')
  const jobs = new Jobs(
    new Runtime(f.db, async (g) => {
      g.emit(marker)
      g.usage?.(9, 5)
      return { text: marker, tokens: 14 }
    }),
  )
  try {
    f.act({ op: 'policy.update', approveTasks: true })
    const key = jobs.start(f.user, {
      op: 'send',
      agent: f.agent,
      team: f.team,
      v: 1,
      text: marker,
      reason: '验证审批',
    })
    const input = { id: key.id, team: f.team }
    assert.equal(jobs.read(f.user, f.team, key.id).status, 'approval')
    assert.equal(f.call({ op: 'list', id: key.id }).calls, 0)
    jobs.update(reviewer, { ...input, op: 'reject', reason: marker })
    jobs.update(f.user, { ...input, op: 'retry' })
    assert.throws(() => jobs.update(reviewer, { ...input, op: 'approve' }), { code: 'RECONFIRM_REQUIRED' })
    const [request] = jobs.list(reviewer, { team: f.team, op: 'list' }).approvals
    const command = {
      ...input,
      op: 'approve',
      commandId: 'approved-retry',
      approvalRequestId: request.approvalRequestId,
      expectedRevision: request.updated,
    }
    const receipt = jobs.update(reviewer, command)
    assert.equal(receipt?.attempt, 2)
    assert.deepEqual(jobs.update(reviewer, command), receipt)
    jobs.pump()
    for (let n = 0; n < 100 && jobs.read(f.user, f.team, key.id).status !== 'done'; n++) await delay(10)
    assert.equal(jobs.read(f.user, f.team, key.id).status, 'done')
    jobs.update(f.user, { op: 'delete', session: key.session, team: f.team })
    await jobs.close()
    f.restart()
    const page = f.call({ op: 'timeline', id: key.id })
    const found = page.items
    assert.ok(found.length > 5)
    assert.ok(found.every((e, i) => !i || e.at >= found[i - 1].at))
    assert.ok(found.some((e) => e.status === 'approval' && e.attempt === 1))
    assert.ok(found.some((e) => e.status === 'rejected'))
    assert.ok(found.some((e) => e.status === 'approval' && e.attempt === 2))
    assert.ok(found.some((e) => e.status === 'queued' && e.approver === reviewer))
    assert.ok(found.some((e) => e.status === 'done' && e.run))
    assert.equal(page.calls, 1)
    assert.equal(page.answers, 1)
    assert.equal(new Set(found.map((e) => e.id)).size, found.length)
    assert.deepEqual(f.call({ op: 'timeline', id: key.id }).items, found)
    assert.equal(f.db.db.prepare('SELECT 1 FROM jobs WHERE team=? AND id=?').get(f.team, key.id), undefined)
    clean(page)
  } finally {
    if (jobs.store.db.isOpen) await jobs.close()
  }
})

test('SEC-06/LOG-02：新旧查询、详情、检索、CSV、外部追踪都不透出评测、凭据或错误正文', (t) => {
  const f = fixture(t)
  const member = f.invite(),
    outsider = f.db.onboard().user
  const r = f.run({
    user: member,
    job: 'job-fault',
    status: 'error',
    trace: 'trace-fault',
    error: '连接超时 ' + marker + credential,
    skills: [marker],
    mcp: [marker],
    checkStamp: marker,
    hash: marker,
    steps: [{ label: marker, ms: 20 }],
    verification: { status: 'wrong', at: 1, details: [marker] },
    checkResult: { hits: [marker], misses: [credential], actual: marker, expected: marker },
  })
  f.db.saveRun(f.team, r)
  f.db.audit(f.team, { at: 1, by: marker, action: marker, target: marker, detail: credential })
  for (const operator of [true, false]) {
    const projected = projectRun(r, operator)
    clean(projected)
    assert.equal(projected.error, '超时')
  }
  assert.equal(r.checkResult?.actual, marker)
  clean(span(f.team, { ...r, telemetryId: marker, parentSpan: credential }))
  for (const op of ['runs', 'changes']) {
    clean(records(f.db, f.user, { team: f.team, op }))
    assert.equal(records(f.db, f.user, { team: f.team, op, q: marker }).total, 0)
  }
  const state = f.db.state(f.user, f.team)
  clean([state.runs, state.audits])
  const input = {
    kind: 'mcp',
    status: 'uncertain',
    source: 'mcp',
    id: 'evt-1',
    job: 'job-fault',
    root: 'job-fault',
    trace: 'trace-fault',
    actor: member,
    owner: member,
    operation: 'op1',
    tool: 'query',
    service: 'svc',
    approval: 'approval1',
    proof: 'proof1',
    delivery: 'unknown',
    fields: ['quantity', 'Authorization', marker],
    authorization: 'Bearer ' + credential,
    params: { password: marker },
    prompt: marker,
    verification: { details: [marker] },
    checkResult: { actual: marker },
    error: marker,
    body: 'PRIVATE-ANSWER',
  } as const
  f.emit({ ...input, fields: [...input.fields] })
  f.emit({ ...input, fields: [], status: 'done' })
  const page = f.call({ op: 'list', id: 'op1' }, member)
  assert.equal(page.total, 1)
  assert.equal(page.items[0].status, 'uncertain')
  assert.deepEqual(page.items[0].fields, ['quantity'])
  assert.equal(f.call({ op: 'list', q: marker }).total, 0)
  clean(f.call({ op: 'detail', id: 'evt-1' }, member))
  clean(logCsv(f.call({ op: 'export', id: 'job-fault' }, member).items, String))
  clean(f.db.db.prepare('SELECT body FROM logEvents WHERE team=?').all(f.team))
  assert.throws(() => f.call({ op: 'detail', id: 'evt-1' }, outsider), denied)
  assert.throws(() => f.call({ op: 'detail', team: f.other, id: 'evt-1' }), absent)
  assert.throws(() => f.call({ op: 'apply' }, member), denied)
  assert.throws(() => f.call({ op: 'correct', id: 'evt-1', status: 'done' }, member), denied)
  f.act({ op: 'member.remove', id: member })
  for (const op of ['detail', 'export', 'list'])
    assert.throws(() => f.call({ op, id: 'evt-1' }, member), denied)
})

test('LOG-03/05：模型调用按账本分别计算正式回答与评审，提额前后的决策仍引用当时的规则', (t) => {
  const f = fixture(t),
    team = f.space(),
    r = f.run({ job: 'billing-root', status: 'running' })
  team.budget = 2
  f.db.write(team)
  const hold = reserveCall(f.db, team, r, model)
  releaseReservation(f.db, team, r, hold)
  assert.equal(f.call({ op: 'list', kind: 'model' }).total, 0)
  const answer = beginCall(f.db, team, r, model, 'live')
  endCall(f.db, team, r, answer, { status: 'done', input: 9, output: 8, estimated: true })
  endCall(f.db, team, r, answer, { status: 'done', input: 999, output: 1 })
  const review = beginCall(f.db, team, r, model, 'review')
  endCall(f.db, team, r, review, { status: 'done', input: 20, output: 4 })
  assert.throws(() => beginCall(f.db, team, r, model), /上限/)
  const calls = f.call({ op: 'list', kind: 'model', id: 'billing-root' })
  assert.deepEqual([calls.total, calls.calls, calls.answers], [2, 2, 1])
  assert.deepEqual(calls.items.map((e) => e.purpose).sort(), ['answer', 'review'])
  const first = f.call({ op: 'list', id: answer, kind: 'model' }).items[0]
  assert.equal(first.usage?.input, 9)
  assert.ok(first.usage?.estimated)
  const saved = charge(f.db, f.team, answer)!
  saveCharge(f.db, f.team, { ...saved, amount: 1.35, receipt: 'rcpt' })
  const updated = f.call<LogRow>({ op: 'detail', id: first.id })
  assert.equal(updated.usage?.amount, 1.35)
  assert.equal(updated.usage?.estimated, false)
  const savedLog = String(f.db.db.prepare('SELECT body FROM logEvents WHERE id=?').get(first.id)?.body)
  assert.doesNotMatch(savedLog, /inputPrice|inputTokens|amount|estimated|reservedCost/)
  team.budget = 5
  f.db.write(team)
  const decisions = f.call({ op: 'list', source: 'billing', status: 'limited' })
  const refusal = decisions.items.find((e) => e.root === r.job)!
  assert.equal(refusal.rules?.find((q) => q.id === 'daily')?.calls, 2)
  assert.equal(refusal.rules?.find((q) => q.id === 'daily')?.used.calls, 2)
  assert.ok(
    f.db.db
      .prepare("SELECT 1 FROM billingEntries WHERE team=? AND kind='audit' AND id=?")
      .get(f.team, refusal.id),
  )
  const amendment = f.call<{ id: string }>({ op: 'correct', id: refusal.id, status: 'error' })
  assert.equal(f.call<LogRow>({ op: 'detail', id: amendment.id }).corrects, refusal.id)
  assert.equal(f.call<LogRow>({ op: 'detail', id: refusal.id }).status, 'limited')
})

test('LOG-04/11：采集失败按组件合并，重启可查缺口，恢复时保留丢弃数和事件入口', (t) => {
  const f = fixture(t, true)
  const first = Date.now() - 10000
  for (const status of ['timeout', 'unavailable', 'error', 'done'] as const) {
    f.emit({ kind: 'system', status, source: 'queue', code: 'QUEUE_CHECK', at: first, id: 'queue-' + status })
  }
  f.db.db.exec(
    "CREATE TEMP TRIGGER log_unavailable BEFORE INSERT ON logEvents WHEN NEW.kind='system' BEGIN SELECT raise(ABORT,'simulated'); END",
  )
  assert.equal(f.emit({ kind: 'system', source: 'boot', status: 'unavailable' }), undefined)
  assert.equal(f.emit({ kind: 'system', source: 'boot', status: 'unavailable' }), undefined)
  f.db.db.exec('DROP TRIGGER log_unavailable')
  const active = f.call({ op: 'list', source: 'collector', status: 'gap' }).items[0]
  assert.equal(active.dropped, 2)
  assert.equal(active.recoveredAt, undefined)
  f.restart()
  assert.equal(f.call<LogRow>({ op: 'detail', id: active.id }).dropped, 2)
  f.emit({ kind: 'system', source: 'runtime', status: 'done' })
  const restored = f.call<LogRow>({ op: 'detail', id: active.id })
  assert.ok(restored.recoveredAt! >= active.since!)
  logGap(f.db, f.team, 'otlp', 4, first)
  logGap(f.db, f.team, 'otlp', 8, first + 5)
  logRecovered(f.db, f.team, 'otlp', first + 500)
  const signals = logSignals(f.db, f.team, first - 1)
  const gap = signals.filter((s) => s.source === 'otlp')
  assert.equal(gap.length, 1)
  assert.equal(gap[0].count, 12)
  assert.equal(gap[0].recoveredAt, first + 500)
  assert.equal(gap[0].href, '#logs/' + gap[0].event + '/' + f.team)
  assert.equal(f.call<LogRow>({ op: 'detail', id: gap[0].event }).ms, 500)
  assert.deepEqual(
    signals
      .filter((s) => s.source === 'queue')
      .map((s) => s.type)
      .sort(),
    ['failure', 'timeout', 'unavailable'],
  )
  assert.equal(signals.find((s) => s.source === 'queue' && s.type === 'failure')?.rate, 0.75)
  logGap(f.db, f.team, 'otlp', 2, first + 600)
  assert.equal(logSignals(f.db, f.team, first + 700).find((s) => s.source === 'otlp')?.count, 2)
  const alert = {
    id: 'alert-one',
    event: gap[0].event,
    owner: f.user,
    at: first,
    reason: marker,
    title: credential,
  }
  put(f.db, f.team, 'alert', alert)
  const detail = () => f.call<LogRow>({ op: 'detail', id: gap[0].event })
  assert.equal(detail().alerts?.[0].owner, f.user)
  assert.equal(detail().alerts?.[0].ack, undefined)
  put(f.db, f.team, 'alert', { ...alert, by: f.user, ack: first + 100, recovered: first + 500 })
  assert.equal(detail().alerts?.[0].ack, first + 100)
  assert.equal(detail().alerts?.[0].recovered, first + 500)
  clean(detail())
  assert.equal(f.call({ op: 'list', source: 'queue', exception: 'timeout', from: first, to: first }).total, 1)
  assert.throws(() => f.call({ op: 'signals' }, f.invite('publisher')), denied)
})

test('SEC-06/LOG-04：外部追踪只发允许字段，模拟传输失败后分团队记缺口与恢复', async (t) => {
  const f = fixture(t)
  const sent: string[] = []
  let available = false
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: { body: string }) => {
    sent.push(init.body)
    return new Response('', { status: available ? 200 : 503 })
  })
  const exporter = telemetry({ MIRA_OTLP_URL: 'http://127.0.0.1:4321/v1/traces' })!
  initLogs(f.db.db, exporter)
  const r = f.run({
    job: 'trace-private',
    by: marker,
    agent: marker,
    model: marker,
    trace: marker,
    telemetryId: marker,
    parentSpan: credential,
    error: marker,
    status: 'error',
    verification: { status: 'wrong', at: 1, details: [marker] },
    skills: [marker],
    mcp: [credential],
  })
  exporter.record(f.team, r)
  exporter.record(f.other, r)
  await exporter.flush()
  assert.equal(f.call({ op: 'list', source: 'otlp' }).items[0].dropped, 1)
  available = true
  exporter.record(f.team, r)
  await exporter.close()
  clean(sent)
  assert.ok(sent.every((body) => !body.includes(f.team) && !body.includes(f.other) && !body.includes(f.user)))
  assert.equal(f.call({ op: 'list', source: 'otlp', status: 'recovered' }).total, 1)
  assert.equal(f.call({ op: 'list', team: f.other, status: 'recovered' }).total, 0)
})

test('LOG-06/08：回执未知、人工核对及远端取消均沿用原编号，事件去重且不保存参数', (t) => {
  const f = fixture(t, true)
  const data = {
    root: 'job-a',
    run: 'run-a',
    trace: 'tr-a',
    operation: 'operation-1',
    service: 'mcp-1',
    tool: 'cap-1',
    definition: 'v1',
    approval: 'a1',
    actor: f.user,
    step: 'step-a',
  }
  for (const [i, status] of (['approval', 'approved', 'running', 'uncertain'] as const).entries())
    f.emit({
      ...data,
      kind: 'mcp',
      source: 'operation',
      status,
      delivery: status === 'uncertain' ? 'unknown' : undefined,
      at: old + i,
      id: 'mcp-' + i,
    })
  for (const [i, status] of (['running', 'pending', 'cancelled'] as const).entries())
    f.emit({
      kind: 'agent',
      source: 'a2a',
      root: 'job-a',
      parent: 'run-a',
      run: 'child',
      parentAgent: f.agent,
      parentVersion: 1,
      status,
      remote: 'remote-1',
      remoteStatus: status,
      at: old + i,
      id: 'a2a-' + i,
    })
  f.restart()
  const receipt: LogInput = {
    ...data,
    kind: 'mcp',
    source: 'operation',
    id: 'receipt-one',
    receipt: 'proof-receipt',
    status: 'done',
    action: '人工核对',
    delivery: 'confirmed',
  }
  f.emit(receipt)
  f.emit(receipt)
  const page = f.call({ op: 'timeline', id: 'operation-1' })
  assert.deepEqual(
    page.items.map((e) => e.status),
    ['approval', 'approved', 'running', 'uncertain', 'done'],
  )
  assert.equal(page.items.at(-1)?.actor, f.user)
  assert.equal(f.call({ op: 'list', tool: 'cap-1', status: 'uncertain', from: old, to: old + 10 }).total, 1)
  assert.deepEqual(
    f.call({ op: 'timeline', id: 'remote-1' }).items.map((e) => e.status),
    ['running', 'pending', 'cancelled'],
  )
  assert.equal(f.call({ op: 'list', id: 'job-a' }).total, 8)
  assert.equal(f.db.db.prepare('SELECT count(*) AS n FROM billingCalls WHERE team=?').get(f.team)?.n, 0)
})

test('LOG-07/10：历史版本和现行版本分开，原文入口重新验权，撤权后详情、回查、搜索和导出一致', (t) => {
  const f = fixture(t),
    reader = f.invite()
  const library = f.act({ op: 'kb.create', name: '检索测试库', scope: 'team' })
  const doc = f.act({ op: 'kb.save', id: library, name: '制度', content: marker })
  f.act({ op: 'kb.save', id: library, doc, v: 1, name: '制度', content: '新的版本' })
  const input: LogInput = {
    kind: 'knowledge',
    source: 'library',
    status: 'done',
    actor: reader,
    owner: reader,
    origin: 'local',
    library,
    doc,
    docVersion: 1,
    part: '2',
    hits: 1,
    at: old,
    job: 'task-1',
  }
  const id = f.emit(input)
  const e = f.call<LogRow>({ op: 'detail', id }, reader)
  assert.deepEqual([e.docVersion, e.currentVersion, e.part], [1, 2, '2'])
  assert.throws(() => f.call({ op: 'source', id }, reader), denied)
  const p = f.preview({ kind: 'knowledge' })
  assert.equal(f.apply(p).processed, 1)
  const list = f.call({ op: 'list', id, scope: 'archive' }, reader)
  assert.equal(list.total, 1)
  const change = (access: boolean) => {
    const team = f.space()
    const lib = team.services.find((s) => s.id === library)!
    lib.policy = {
      scope: 'selected',
      revision: (lib.policy?.revision || 0) + 1,
      grants: access ? [{ id: reader, level: 'read', docs: [doc] }] : [],
    }
    f.db.write(team)
  }
  change(true)
  assert.equal(f.call<{ version: number }>({ op: 'source', id }, reader).version, 1)
  assert.deepEqual(f.call({ op: 'access', id }, reader), { allowed: true })
  change(false)
  assert.deepEqual(f.call({ op: 'access', id }, reader), { allowed: false })
  for (const op of ['source', 'detail']) assert.throws(() => f.call({ op, id }, reader), absent)
  for (const op of ['list', 'export'])
    assert.equal(f.call({ op, q: doc, scope: 'all', anchor: list.anchor }, reader).total, 0)
  clean(f.db.db.prepare('SELECT body FROM logArchive WHERE team=?').all(f.team))
})

test('LOG-09/SEC-06：真实试岗和个人事项按当前委托范围隔离，主管、发布人及撤权后的旧链接不可见', async (t) => {
  const f = fixture(t),
    member = f.invite(),
    publisher = f.invite('publisher')
  const jobs = new Jobs(
    new Runtime(f.db, async (g) => {
      g.emit(marker)
      return { text: marker, tokens: 1 }
    }),
  )
  try {
    const call = (x: Action, user = f.user) =>
      jobs.staff.handle(user, { team: f.team, ...x }) as { id: string }
    const staff = call({
      op: 'profile',
      name: '测试员工',
      title: '日志核对',
      department: '测试',
      manager: f.user,
      duties: '检查交付',
      agents: [f.agent],
      dispatchers: [member],
      stamp: f.db.state(f.user, f.team).staffStamp,
    }).id
    confirmTrialFixture(jobs, f.user, f.team, staff, f.agent)
    call({ op: 'status', staff, rev: 1, status: 'active' })
    const selected = f.space().employees!.find((e) => e.id === staff)!
    const profile = f.call({ op: 'list', staff: selected.code, kind: 'staff' })
    assert.ok(profile.items.some((e) => e.action === '试岗确认' && e.proof))
    const privateCase = call(
      {
        op: 'create',
        staff,
        agent: f.agent,
        lane: 'personal',
        title: marker,
        text: marker,
        nonce: uid(),
        deadline: Date.now() + 600000,
      },
      member,
    ).id
    const personal = f.call({ op: 'list', id: privateCase }, member)
    assert.ok(personal.total > 0)
    assert.ok(personal.items.every((e) => e.lane === 'personal'))
    clean(personal)
    for (const user of [publisher, f.user]) {
      assert.equal(f.call({ op: 'export', id: privateCase }, user).total, 0)
      assert.equal(f.call({ op: 'list', id: privateCase }, user).total, 0)
      assert.throws(() => f.call({ op: 'detail', id: personal.items[0].id }, user), absent)
    }
    f.act({ op: 'member.update', id: member, role: 'editor' })
    assert.equal(f.call({ op: 'list', id: privateCase }, member).total, 0)
    assert.throws(() => f.call({ op: 'detail', id: personal.items[0].id }, member), absent)
    clean(f.db.db.prepare('SELECT body FROM logEvents WHERE team=?').all(f.team))
  } finally {
    await jobs.close()
  }
})

test('LOG-12/13：预览绑定当前范围，少行和内容损坏均保留在线副本，重试后重启可完整回查', (t) => {
  const f = fixture(t, true)
  const reader = f.invite()
  const seed = (id: string, at: number) =>
    f.emit({
      kind: 'run',
      actor: reader,
      owner: reader,
      id,
      at,
      root: 'task-log-13',
      source: 'runtime',
      status: 'done',
    })
  seed('one', old)
  seed('two', old + 1)
  seed('recent', Date.now())
  f.emit({
    kind: 'mcp',
    source: 'mcp',
    root: 'task-log-13',
    operation: 'open-1',
    status: 'uncertain',
    delivery: 'unknown',
    at: old,
  })
  const preview = f.preview({ kind: 'run' })
  assert.equal(preview.count, 2)
  seed('three', old + 2)
  assert.throws(() => f.apply(preview), /重新预览/)
  const current = f.preview({ kind: 'run' })
  assert.equal(current.count, 3)
  const online = () => f.call({ op: 'list', scope: 'online', id: 'task-log-13', kind: 'run' }).total
  f.db.db.exec(
    "CREATE TEMP TRIGGER omit_copy AFTER INSERT ON logArchive WHEN NEW.id='two' BEGIN DELETE FROM logArchive WHERE rowid=NEW.rowid; END",
  )
  const missing = f.apply(current)
  assert.equal(missing.failure, 'missing')
  assert.deepEqual([missing.expected, missing.actual, missing.processed, online()], [3, 2, 0, 4])
  f.db.db.exec('DROP TRIGGER omit_copy')
  const retry = () => f.preview({ kind: 'run', version: 1 })
  f.db.db.exec(
    "CREATE TEMP TRIGGER alter_copy AFTER INSERT ON logArchive WHEN NEW.id='two' BEGIN UPDATE logArchive SET body='{}' WHERE rowid=NEW.rowid; END",
  )
  const corrupt = f.apply(retry(), missing.id)
  assert.equal(corrupt.failure, 'content')
  assert.equal(corrupt.retryOf, missing.id)
  assert.deepEqual([corrupt.actual, corrupt.processed, online()], [3, 0, 4])
  f.db.db.exec('DROP TRIGGER alter_copy')
  assert.equal(f.db.db.prepare('SELECT count(*) AS n FROM logArchive').get()?.n, 0)
  const good = f.apply(retry(), corrupt.id)
  assert.deepEqual([good.processed, good.retryOf, online()], [3, corrupt.id, 1])
  assert.equal(f.call({ op: 'list', scope: 'online', id: 'open-1' }).total, 1)
  assert.equal(f.call<{ actual: number }>({ op: 'verify', batch: good.id }).actual, 3)
  f.restart()
  assert.deepEqual(
    f.call({ op: 'timeline', id: 'task-log-13', kind: 'run' }, reader).items.map((e) => e.id),
    ['one', 'two', 'three', 'recent'],
  )
  assert.equal(f.call<LogRow>({ op: 'detail', id: 'two' }, reader).archived, true)
  assert.equal(f.call({ op: 'list', scope: 'archive', batch: good.id }, reader).total, 3)
  assert.equal(f.call({ op: 'list', q: '回查归档', kind: 'audit' }).total > 0, true)
  const settings = f.call<LogSettings>({ op: 'settings' })
  assert.ok(settings.batches.some((b) => b.failure === 'content'))
  assert.ok(settings.batches.some((b) => b.failure === 'missing'))
  f.act({ op: 'member.remove', id: reader })
  assert.throws(() => f.call({ op: 'detail', id: 'two' }, reader), denied)
  f.db.db.prepare("UPDATE logArchive SET body='{}' WHERE team=? AND id=?").run(f.team, 'two')
  assert.equal(f.call<{ failure: string }>({ op: 'verify', batch: good.id }).failure, 'content')
  assert.throws(() => f.call({ op: 'export', scope: 'archive' }), /校验失败/)
})

test('LOG-10/12：保留在线与归档副本不重复；清理不删除审批、回执及计量；采集规则只改变所选类型', (t) => {
  const f = fixture(t)
  const r = f.run()
  const c = beginCall(f.db, f.space(), r, model)
  endCall(f.db, f.space(), r, c, { status: 'done', input: 1, output: 1 })
  const base = { kind: 'system', source: 'startup', at: old, status: 'error' } as const
  const id = f.emit(base)
  const keep = f.apply(f.preview({ mode: 'keep' }))
  assert.equal(keep.processed, 1)
  for (const scope of ['online', 'archive', 'all']) assert.equal(f.call({ op: 'list', scope, id }).total, 1)
  const move = f.apply(f.preview({ mode: 'archive', version: 1 }))
  assert.equal(move.processed, 1)
  for (const batch of [keep.id, move.id]) {
    const filter = { scope: 'archive', batch } as const
    const data = f.call({ op: 'list', filter })
    assert.equal(data.total, 1)
    assert.equal(data.items[0].batch, batch)
    assert.equal(f.call<LogRow>({ op: 'detail', id, filter }).batch, batch)
    assert.equal(
      logPath(id, f.team, { ...filter, q: credential }),
      'logs/' + id + '/' + f.team + '/scope=archive&batch=' + batch,
    )
  }
  f.emit({ kind: 'mcp', source: 'mcp', at: old, id: 'ordinary', status: 'done' })
  f.emit({ kind: 'mcp', source: 'mcp', at: old, id: 'pending', operation: 'transfer', status: 'uncertain' })
  f.emit({ kind: 'mcp', source: 'mcp', at: old, id: 'evidence', approval: 'ref', status: 'approved' })
  const p = f.preview({ kind: 'mcp', mode: 'delete', level: 'error' })
  assert.deepEqual([p.count, p.held], [1, 2])
  const result = f.apply(p)
  assert.equal(result.processed, 1)
  assert.equal(f.call({ op: 'list', id: 'ordinary' }).total, 0)
  assert.equal(f.call({ op: 'list', id: 'transfer' }).total, 1)
  assert.equal(f.call({ op: 'list', id: 'ref' }).total, 1)
  assert.ok(charge(f.db, f.team, c))
  f.emit({ kind: 'mcp', source: 'mcp', id: 'filtered', status: 'done' })
  f.emit({ kind: 'mcp', source: 'mcp', id: 'blocking', status: 'timeout' })
  f.emit({ kind: 'run', source: 'jobs', id: 'other-kind', status: 'done' })
  assert.equal(f.call({ op: 'list', id: 'filtered' }).total, 0)
  assert.equal(f.call({ op: 'list', id: 'blocking' }).total, 1)
  assert.equal(f.call({ op: 'list', id: 'other-kind' }).total, 1)
  const checks = f.call({ op: 'list', source: 'logs' })
  assert.ok(checks.items.some((e) => e.action === '调整保留策略'))
  assert.ok(checks.items.some((e) => e.action === '处理到期日志'))
  for (const table of logTables)
    assert.ok(f.db.db.prepare('SELECT name FROM sqlite_master WHERE name=?').get(table))
})

test('LOG-03/06/10：外部调用不依赖 Mira 任务编号，限流、允许、拒绝、撤权均可追踪，导出留痕', (t) => {
  const f = fixture(t)
  const member = f.invite('editor')
  const insert = f.db.db.prepare('INSERT INTO gatewayEvents(id,team,at,body) VALUES(?,?,?,?)')
  for (const [i, decision] of ['允许', '拒绝', '限流', '允许'].entries()) {
    const id = 'gw' + i
    const g = {
      id,
      at: old + i,
      team: f.team,
      action: i === 3 ? '撤销授权' : '调用',
      by: f.user,
      decision,
      app: 'app-a',
      enterprise: 'east',
      call: 'outer-call',
      grant: 'grant-a',
      service: 'inventory',
      principal: 'wang',
      receiver: 'progress',
      capability: 'lookup_stock',
      reason: marker,
      before: credential,
      after: marker,
    }
    insert.run(id, f.team, g.at, JSON.stringify(g))
  }
  const filter = { id: 'outer-call', from: old, to: old + 3, tool: 'lookup_stock', person: 'W01' }
  const rows = f.call({ op: 'timeline', filter })
  assert.deepEqual(
    rows.items.map((e) => e.status),
    ['allowed', 'denied', 'limited', 'revoked'],
  )
  assert.ok(
    rows.items.every(
      (e) => !e.job && e.actor === 'W01' && e.application === 'app-a' && e.receiver === 'progress',
    ),
  )
  const exported = f.call({ op: 'export', filter })
  assert.equal(exported.total, 4)
  assert.equal(f.call({ op: 'list', filter }, member).total, 0)
  assert.throws(() => f.call({ op: 'detail', id: 'gw1' }, member), absent)
  assert.equal(f.call({ op: 'list', q: '导出日志' }).total, 1)
  clean(logCsv(exported.items, String))
})

test('LOG-02/06：业务显式上报送达未知，原会话已不存在时仍可核对一次，撤权后不能按回执反查', async (t) => {
  const f = fixture(t, true)
  const owner = f.invite(),
    other = f.invite('publisher')
  const team = f.space(),
    me = team.members.find((m) => m.id === owner)!
  const service = team.services[1],
    tool = service.allowed[0]
  team.business = {
    revision: 1,
    stops: [],
    rules: [
      {
        service: service.id,
        tool,
        kind: 'write',
        enabled: true,
        agents: [f.agent],
        people: [owner],
        approvers: [f.user],
        until: Date.now() + day,
        fields: [],
        results: [],
        revision: 1,
        definition: 'v1',
      },
    ],
  }
  f.db.write(team)
  const op: OperationRecord = {
    id: uid(),
    team: f.team,
    job: uid(),
    at: old,
    updated: old,
    actor: owner,
    owner,
    actorScope: fingerprint([owner, me.access, me.role]),
    service: service.id,
    tool,
    agent: f.agent,
    version: 1,
    definition: 'v1',
    approval: uid(),
    approver: f.user,
    request: marker,
    argsHash: credential,
    state: 'sending',
    run: uid(),
  }
  f.db.db
    .prepare('INSERT INTO operations(id,team,job,at,request,body) VALUES(?,?,?,?,?,?)')
    .run(op.id, f.team, op.job, op.at, op.request, JSON.stringify(op))
  assert.equal(f.call({ op: 'list', id: op.id }).total, 0)
  recoverOperations(f.db)
  f.restart()
  const first = f.call({ op: 'list', id: op.id }, owner).items[0]
  assert.equal(first.status, 'uncertain')
  assert.equal(first.delivery, 'unknown')
  assert.equal(first.approval, op.approval)
  assert.throws(() => f.call({ op: 'detail', id: first.id }, other), absent)
  const check = {
    team: f.team,
    op: 'check',
    id: op.id,
    state: 'done',
    receipt: 'REC-449',
    evidence: 'PROOF-45',
  }
  await businessApi(f.db, f.user, check)
  await businessApi(f.db, f.user, check)
  const events = f.call({ op: 'timeline', id: op.id })
  assert.deepEqual(
    events.items.map((e) => e.status),
    ['uncertain', 'done'],
  )
  assert.equal(events.items[1].actor, f.user)
  assert.deepEqual(events.items[1].evidence, [check.evidence])
  assert.equal(events.items[1].receipt, check.receipt)
  clean(events)
  assert.equal(f.call({ op: 'export', id: check.receipt }, other).total, 0)
  const revised = f.space()
  revised.business!.rules[0].enabled = false
  f.db.write(revised)
  assert.throws(() => f.call({ op: 'detail', id: first.id }), absent)
  assert.equal(f.call({ op: 'export', q: check.receipt }).total, 0)
  assert.equal(f.call({ op: 'export', id: op.id }, owner).total, 2)
})

test('LOG-02/03/13：同一团队的 Gateway 受信和演练事件、复核人、归档及重启回查均按隔离键区分', (t) => {
  const original = process.env
  process.env = { ...original, MIRA_GATEWAY_MODE: 'demo', MIRA_ORIGIN: '' }
  t.after(() => {
    process.env = original
  })
  const f = fixture(t, true)
  const demoReviewer = f.invite('publisher'),
    trustedReviewer = f.invite('publisher')
  const assign = (reviewer: string) => {
    const cfg = getSpace(f.db, f.team)
    const me = f.space().members.find((m) => m.id === reviewer)!
    cfg.reviewers = [reviewer]
    cfg.memberships = { [reviewer]: me.access || me.id }
    saveSpace(f.db, cfg)
  }
  const report = (mode: 'demo' | 'trusted') => {
    gatewayEvent(f.db, f.team, {
      action: '调用能力',
      decision: mode === 'demo' ? '允许' : '拒绝',
      call: 'reused-call',
      app: 'app-' + mode,
      service: 'inventory',
      by: mode === 'demo' ? 'W01' : 'buyer-grant',
      principal: mode === 'demo' ? 'wang' : 'verified',
      capability: 'lookup_stock',
      reason: marker,
    })
    const key = gatewayTableKey(f.team)
    f.db.db
      .prepare("UPDATE gatewayEvents SET body=json_set(body,'$.at',?),at=? WHERE team=?")
      .run(old, old, key)
  }
  const rows = (viewer = f.user) => f.call({ op: 'list', filter: { id: 'reused-call' } }, viewer)
  assign(demoReviewer)
  report('demo')
  const demo = rows(demoReviewer).items[0]
  assert.equal(demo.application, 'app-demo')
  assert.equal(rows(trustedReviewer).total, 0)
  const clear = f.preview({ kind: 'mcp', mode: 'delete' })
  assert.deepEqual([clear.count, clear.held], [0, 1])
  const demoBatch = f.apply(f.preview({ kind: 'mcp' }))
  assert.equal(demoBatch.processed, 1)
  assert.equal(f.call<LogRow>({ op: 'detail', id: demo.id }).archived, true)
  process.env.MIRA_GATEWAY_MODE = 'trusted'
  process.env.MIRA_GATEWAY_SECRET_LOGS_FIXTURE = 'fictional-value'
  const issuer = 'https://id.example.test'
  process.env.MIRA_GATEWAY_TRUST = JSON.stringify([
    {
      team: f.team,
      tenant: 'tenant-a',
      origin: 'https://app.example.test',
      issuer,
      introspect: issuer + '/verify',
      exchange: issuer + '/exchange',
      secretEnv: 'MIRA_GATEWAY_SECRET_LOGS_FIXTURE',
      targets: { inventory: 'https://business.example.test/inventory' },
      bindings: [
        {
          id: 'buyer-grant',
          client: 'app-a',
          label: '测试接入',
          origin: 'tenant-a',
          audience: 'named',
          transport: 'gateway',
          service: 'inventory',
          purpose: 'query',
          subject: 'reader-a',
          site: 'NORTH',
          recipient: 'reader-a',
          receiver: 'self',
          caps: ['lookup_stock'],
        },
      ],
    },
  ])
  assert.equal(rows().total, 0)
  assert.throws(() => f.call({ op: 'detail', id: demo.id }), absent)
  assert.throws(() => f.call({ op: 'verify', batch: demoBatch.id }), absent)
  assert.equal(f.call<LogSettings>({ op: 'settings' }).batches.length, 0)
  assign(trustedReviewer)
  report('trusted')
  f.restart()
  const trusted = rows(trustedReviewer)
  assert.equal(trusted.total, 1)
  assert.equal(trusted.items[0].actor, 'buyer-grant')
  assert.equal(trusted.items[0].application, 'app-trusted')
  assert.equal(trusted.items[0].gatewayMode, 'trusted')
  assert.equal(rows(demoReviewer).total, 0)
  assert.equal(f.call({ op: 'export', id: demo.id }).total, 0)
  const trustedBatch = f.apply(f.preview({ kind: 'mcp', version: 1 }))
  assert.equal(trustedBatch.processed, 1)
  assert.equal(rows(trustedReviewer).items[0].archived, true)
  const cfg = getSpace(f.db, f.team)
  cfg.reviewers = []
  saveSpace(f.db, cfg)
  assert.equal(rows(trustedReviewer).total, 0)
  assert.throws(() => f.call({ op: 'detail', id: trusted.items[0].id }, trustedReviewer), absent)
  process.env.MIRA_GATEWAY_MODE = 'demo'
  assert.equal(rows(demoReviewer).items[0].id, demo.id)
  assert.equal(f.call({ op: 'export', q: 'app-trusted' }).total, 0)
  assert.throws(() => f.call({ op: 'verify', batch: trustedBatch.id }), absent)
  clean(f.db.db.prepare('SELECT body FROM logArchive').all())
})

test('LOG-04：异常来源不阻塞其他记录，修复后终止缺口且不包含失败正文', (t) => {
  const f = fixture(t)
  const bad = f.run(),
    valid = f.run()
  f.db.db
    .prepare('INSERT INTO runs(id,at,team,body) VALUES(?,?,?,?)')
    .run(bad.id, bad.at, f.team, JSON.stringify({ ...bad, status: marker, error: credential }))
  f.db.saveRun(f.team, valid)
  const all = f.call({ op: 'list' })
  assert.ok(all.items.find((e) => e.run === valid.id))
  const gap = all.items.find((e) => e.source === 'collector.runs' && e.status === 'gap')!
  assert.equal(gap.dropped, 1)
  clean(all)
  f.db.saveRun(f.team, bad)
  const recovered = f.call<LogRow>({ op: 'detail', id: gap.id })
  assert.ok(recovered.recoveredAt)
  assert.equal(f.call({ op: 'list', id: bad.id }).total, 1)
  assert.equal(f.call({ op: 'list', exception: 'INVALID_SOURCE_RECORD' }).total, 1)
  clean(f.db.db.prepare('SELECT body FROM logEvents WHERE team=?').all(f.team))
})

test('LOG-01/06/07/08：任务更新持续保留步骤和原编号，区分部分成功、受理、拒绝、无命中和取消待确认', (t) => {
  const f = fixture(t, true)
  const job = uid(),
    run = uid()
  const step = {
    at: old,
    updated: old + 1,
    runId: run,
    args: { quantity: marker },
    binding: 'v-1',
    name: marker,
    route: marker,
    label: marker,
  }
  const steps = [
    { ...step, kind: 'library', status: 'done', id: 'retrieval' },
    {
      ...step,
      kind: 'agent',
      status: 'running',
      id: 'peer-step',
      peerId: f.agent,
      peerVersion: 1,
      remoteId: 'other-job',
      remoteStatus: 'working',
    },
    {
      ...step,
      kind: 'operation',
      status: 'uncertain',
      id: 'operation-id',
      outcome: 'accepted',
      approvedBy: f.user,
      proof: 'sealed',
    },
    { ...step, kind: 'resource', status: 'error', id: 'unreachable', detail: '连接超时 ' + marker },
  ]
  const item = {
    id: job,
    team: f.team,
    owner: f.user,
    agent: f.agent,
    v: 1,
    attempt: 2,
    created: old,
    updated: old + 1,
    status: 'running',
    origins: [],
    history: [{ at: old + 1, text: marker }],
    progress: { trace: run, steps },
    text: marker,
    answer: credential,
  }
  const stmt = f.db.db.prepare(`INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET body=excluded.body,status=excluded.status,updated=excluded.updated`)
  const save = () =>
    stmt.run(job, f.team, f.user, 'history', item.status, old, item.updated, JSON.stringify(item))
  save()
  item.updated++
  item.status = 'error'
  Object.assign(steps[1], { status: 'pending', updated: item.updated })
  Object.assign(steps[2], { outcome: 'denied', status: 'declined', updated: item.updated })
  save()
  item.updated++
  Object.assign(steps[1], { status: 'cancelled', updated: item.updated, remoteStatus: 'cancelled' })
  save()
  f.restart()
  const timeline = f.call({ op: 'timeline', id: job })
  assert.ok(timeline.items.some((e) => e.status === 'partial' && e.attempt === 2))
  assert.equal(timeline.items.find((e) => e.step === 'retrieval')?.status, 'miss')
  const fault = f.call({ op: 'list', kind: 'system', id: job, exception: 'timeout' })
  assert.equal(fault.total, 1)
  assert.equal(fault.items[0].step, 'unreachable')
  assert.equal(fault.items[0].code, 'STEP_TIMEOUT')
  assert.equal(
    logSignals(f.db, f.team, old).find((s) => s.source === 'resource' && s.type === 'timeout')?.count,
    1,
  )
  assert.deepEqual(
    f.call({ op: 'timeline', id: 'other-job' }).items.map((e) => e.status),
    ['running', 'pending', 'cancelled'],
  )
  const events = f.call({ op: 'timeline', id: 'operation-id' }).items
  assert.deepEqual(
    events.map((e) => e.status),
    ['waiting', 'rejected'],
  )
  assert.deepEqual(
    events.map((e) => e.delivery),
    ['sent', 'blocked'],
  )
  assert.deepEqual(events[0].fields, ['quantity'])
  clean(timeline)
})
