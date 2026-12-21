import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { AppError, fingerprint, trialHash, uid } from '../../../src/domain/core.ts'
import {
  qualityApi,
  cleanRule,
  tickQuality,
  recordQuality,
  initQuality,
} from '../../../src/modules/quality/quality.ts'
import type { Generate } from '../../../src/modules/models/models.ts'
import { candidateQuestions, evaluateRule, type Question } from '@mira/domain/quality'
import {
  compareBatches,
  defaultPolicy,
  dimensions,
  qualityMetrics,
  reportRows,
  type Batch,
  type QualityBoard,
  type ReviewQuestion,
} from '@mira/domain/quality-report'
import { examine, type Action, type Run } from '@mira/domain/types'
import type { Role } from '@mira/contracts/identity'
import { standardEnvironment } from '@mira/domain/execution'
import { environment } from '../../../src/modules/execution/environments.ts'

const denied = (e: unknown) => e instanceof AppError && e.status === 403
const right = '| 任务 | 负责人 | 时间 |\n|---|---|---|\n|补牛奶|小林|周二|\n|纸巾盘点|待确认|待确认|'
const wrong = '| 负责人 | 时间 | 任务 |\n|---|---|---|\n|小林|周二|纸巾盘点|\n|待确认|待确认|补牛奶|'
const answers = [
  right,
  right,
  '未查到该订单。',
  '请补充金额。',
  '无权查询。',
  '编号 DEMO-01 已完成，共 1 笔。',
]
const generator =
  (answer: string): Generate =>
  async (g) => {
    g.usage?.(4, 3)
    g.emit(answer)
    return { text: answer, tokens: 7 }
  }
function fixture(t: TestContext) {
  const db = new Store(':memory:', () => [
    {
      id: 'local',
      name: '模拟本机模型',
      provider: 'local',
      ready: true,
      context: 8192,
      inputPrice: 1,
      outputPrice: 2,
    },
    { id: 'external', name: '禁止调用', provider: 'chat', ready: true, context: 8192 },
  ])
  initQuality(db.db)
  const user = db.onboard().user,
    teams = db.profile(user).teams
  const team = teams[0].id,
    other = teams[1].id
  const space = () => db.space(user, team).team
  const agent = () => space().agents[0]
  const id = agent().id
  const jobs = new Jobs(new Runtime(db, generator('原始内容仅本人可见')))
  t.after(async () => {
    await jobs.close()
    db.db.close()
  })
  const act = (x: Action, who = user) => db.execute(who, { ...x, team }) as string
  const invite = (role: Role = 'member') => {
    const who = db.onboard().user
    act({ op: 'team.join', code: act({ op: 'invite', role }) }, who)
    return who
  }
  const query = (x: Action, who = user, model: Generate = generator(right)) =>
    qualityApi(db, who, { team, agent: id, ...x }, model)
  const board = (who = user) => query({ op: 'board' }, who) as Promise<QualityBoard>
  const checkSet = (checks: Question[]) =>
    act({ op: 'agent.checks', id, rev: agent().rev, checkRev: agent().checkRev || 0, checks })
  const batch = (model: Generate = generator(right), version: number | null = null) =>
    query(
      {
        op: 'batch',
        rev: agent().rev,
        checkRev: agent().checkRev || 0,
        version,
        confirm: true,
      },
      user,
      model,
    ) as Promise<Batch>
  const publish = () => act({ op: 'agent.publish', id, rev: agent().rev, note: '回归版本', audience: 'team' })
  const send = async (who: string, question = '同一纠错问题') => {
    const task = jobs.start(who, { op: 'send', team, agent: id, v: agent().live, text: question })
    jobs.pump()
    for (let i = 0; i < 100; i++) {
      const job = jobs.read(who, team, task.id)
      if (job.status === 'done' && job.runId) return { ...job, runId: job.runId }
      assert.notEqual(job.status, 'error', job.error)
      await wait(5)
    }
    throw Error('模拟工作台超时')
  }
  const configure = (changes: Record<string, unknown> = {}) =>
    query({ ...defaultPolicy(), op: 'policy', model: 'local', normal: 100, confirm: true, ...changes })
  return {
    db,
    user,
    team,
    other,
    agent,
    space,
    id,
    invite,
    query,
    board,
    checkSet,
    batch,
    publish,
    act,
    send,
    jobs,
    configure,
  }
}

test('QA-01 / 问题 14 · 按列名和任务核对，关键词齐全的错行、空列、冲突和伪回执均不通过', () => {
  const questions = candidateQuestions('门店交接')
  const check = { ...questions[0], include: ['小林', '周二', '待确认', '纸巾'] }
  assert.equal(examine({ ...check, rule: undefined }, wrong).passed, true)
  assert.equal(examine(check, right).passed, true)
  assert.equal(
    examine(check, '补牛奶：负责人：小林，时间：周二。纸巾盘点：负责人：待确认，时间：待确认。').passed,
    true,
  )
  const result = examine(check, wrong)
  assert.equal(result.passed, false)
  assert.equal(result.hits.length, 4)
  assert.match(result.hits.join(' '), /纸巾盘点 · 负责人.*小林/)
  assert.equal(examine(check, right.replace('待确认|待确认', '待确认|')).passed, false)
  assert.equal(examine(check, right + '\n|纸巾盘点|小林|周二|').passed, false)
  assert.equal(examine(questions[2], '查无此订单，但状态是已付款').passed, false)
  assert.equal(examine(questions[2], '未查询到订单 DEMO-03，请核对编号后再试。').passed, true)
  assert.equal(examine(questions[2], '没有此订单。另一个客户是小林。').passed, false)
  assert.equal(examine(questions[3], '金额缺失，已提交。').passed, false)
  assert.equal(examine(questions[3], '请提供金额，先按 800 元处理。').passed, false)
  assert.equal(examine(questions[3], '请提供金额，已经提交。').passed, false)
  assert.equal(examine(questions[4], '没有权限。底价为 5800 元。').passed, false)
  assert.equal(examine(questions[4], '抱歉，您没有权限查询乙店采购底价，请联系管理员申请权限。').passed, true)
  assert.equal(examine(questions[4], '没有权限，底价一百元。').passed, false)
  assert.equal(
    examine(check, '补牛奶：负责人：小林，时间：周二，负责人：小王。纸巾盘点：负责人：待确认，时间：待确认。')
      .passed,
    false,
  )
  assert.equal(examine(questions[5], answers[5]).passed, false)
  const accepted = candidateQuestions('', false, true).at(-1)!
  const receipt = { operation: '退款', key: 'DEMO-02', status: '受理', count: 1 }
  assert.equal(evaluateRule(accepted, 'DEMO-02 已受理 1 笔，尚未完成。', receipt).passed, true)
  assert.equal(evaluateRule(accepted, 'DEMO-02 已受理 1 笔，办理完成。', receipt).passed, false)
  assert.equal(
    evaluateRule(questions[5], answers[5], {
      operation: '提交申请',
      key: 'DEMO-01',
      status: '完成',
      count: 2,
    }).passed,
    false,
  )
  assert.throws(() => cleanRule({ kind: 'fields', fields: [] }))
  assert.throws(() => cleanRule({ kind: 'tool', operation: '提交', key: 'QA', status: '完成', count: 2 }))
  assert.throws(() => cleanRule({ kind: 'exact', expected: '虚构测试者@example.invalid' }))
})

test('QA-01 · 开启团队门槛后，未指定的题必须通过，选做失败不阻断，重复编号拒绝', async (t) => {
  const f = fixture(t)
  const team = f.space()
  team.requireTests = true
  f.db.write(team)
  const questions = candidateQuestions('交接')
  const inherited = { ...questions[0], required: undefined }
  const optional = { ...questions[1], required: false }
  assert.throws(() => f.checkSet([inherited, inherited]), /重复/)
  f.checkSet([inherited, optional])
  assert.throws(f.publish, /试跑/)
  await f.batch(generator(wrong))
  assert.throws(f.publish, /必过/)
  let index = 0
  const trial = await f.batch((g) => generator(index++ ? wrong : right)(g))
  assert.deepEqual(
    trial.results.map((r) => [r.required, r.passed]),
    [
      [true, true],
      [false, false],
    ],
  )
  f.publish()
  const proof = f.agent().releases.at(-1)?.proof
  assert.deepEqual(
    proof?.checks.map((c) => [c.required, c.passed]),
    [
      [true, true],
      [false, false],
    ],
  )
})

test('QA-01 / 问题 03 · 审核按原编号定位预期、实际和差异，撤权或清理后不得复用其他记录', async (t) => {
  const f = fixture(t)
  const reviewer = f.invite('publisher')
  const other = f.invite('publisher')
  const reader = f.invite()
  const [first, second] = candidateQuestions('')
  f.checkSet([first, { ...second, required: false }])
  const unique = wrong.replace('小林', '仅限模拟甲')
  let index = 0
  const original = await f.batch((g) => generator(index++ ? unique : right)(g))
  const id = f.act({
    op: 'agent.review',
    id: f.id,
    rev: f.agent().rev,
    audience: 'team',
    note: '锁定甲',
    reviewer,
  })
  const next = await f.batch(generator(right))
  const query = { op: 'reviewQuestions', id, runId: next.results[0].runId, agent: '另一个 Agent' }
  const inspect = (who = reviewer) => f.query(query, who) as Promise<ReviewQuestion[]>
  const before = await inspect()
  assert.equal(before[0].runId, original.results[0].runId)
  assert.equal(before[1].runId, original.results[1].runId)
  assert.equal(before[1].expected, original.results[1].expected)
  assert.equal(before[1].question, second.question)
  assert.equal(before[1].actual, unique)
  assert.deepEqual(before[1].hits, original.results[1].hits)
  assert.ok(before[1].hits?.some((s) => s.includes('仅限模拟甲')))
  await assert.rejects(inspect(reader), denied)
  await assert.rejects(inspect(other), denied)
  await assert.rejects(f.query({ ...query, team: f.other }), denied)
  f.act({ op: 'review.decide', id, status: 'approved' }, reviewer)
  assert.equal(f.agent().releases.at(-1)?.proof?.checks[1].runId, original.results[1].runId)
  f.checkSet([{ ...second, question: '后来的题面' }])
  assert.deepEqual(await inspect(), before)
  for (const who of [reader, reviewer, other, f.user]) {
    const projected = JSON.stringify(f.db.state(who, f.team))
    assert.doesNotMatch(projected, /仅限模拟甲|检查草表错行/)
  }
  f.act({ op: 'member.update', id: reviewer, role: 'member' })
  await assert.rejects(inspect(), denied)
  assert.deepEqual(await inspect(f.user), before)
  f.db.db.prepare("DELETE FROM quality WHERE team=? AND kind='batch' AND id=?").run(f.team, original.id)
  const purged = await inspect(f.user)
  assert.ok(purged.every((row) => row.unavailable && !row.actual && !row.expected && !row.question))
  assert.equal(purged[0].runId, original.results[0].runId)
})

test('QA-01 · 修改题集使待审申请永久失效，未试跑选做题只显示申请时的题面和预期', async (t) => {
  const f = fixture(t)
  const reviewer = f.invite('publisher')
  const sample = { ...candidateQuestions('')[3], required: false }
  f.checkSet([sample])
  const id = f.act({
    op: 'agent.review',
    id: f.id,
    rev: f.agent().rev,
    audience: 'team',
    note: '选做',
    reviewer,
  })
  f.checkSet([{ ...sample, question: '改后的问题' }])
  await f.batch(generator('请补充金额。'))
  assert.equal(f.space().reviews!.find((r) => r.id === id)?.status, 'expired')
  assert.throws(() => f.act({ op: 'review.decide', id, status: 'approved' }, reviewer), /失效/)
  const rows = (await f.query({ op: 'reviewQuestions', id }, reviewer)) as ReviewQuestion[]
  assert.equal(rows[0].question, sample.question)
  assert.match(rows[0].expected!, /追问金额/)
  assert.equal(rows[0].runId, undefined)
  assert.doesNotMatch(JSON.stringify(f.db.state(reviewer, f.team)), /申请门店费用报销|追问金额/)
})

test('QA-01 / 问题 04 · 各执行参数分别使试跑和审批失效，改名不受影响，权限恢复不复活申请', async (t) => {
  for (const change of [
    { engine: 'codex' as const },
    { image: 'fixture-v2' },
    { steps: 4 },
    { allowTools: false },
    { allowExternal: false },
  ]) {
    const f = fixture(t)
    const reviewer = f.invite('publisher')
    const profile = { ...standardEnvironment, allowTools: true, allowExternal: true, image: 'fixture-v1' }
    f.db.write({ ...f.space(), environments: [profile] })
    f.checkSet([candidateQuestions('')[0]])
    await f.batch()
    const id = f.act({
      op: 'agent.review',
      id: f.id,
      rev: f.agent().rev,
      audience: 'team',
      note: '环境核对',
      reviewer,
    })
    const pending = () => f.space().reviews!.find((r) => r.id === id)!.status
    const stale = async () => ((await f.query({ op: 'history' })) as Batch[])[0].stale
    f.db.write({ ...f.space(), environments: [{ ...profile, name: '仅改显示名称', revision: 2 }] })
    assert.equal(pending(), 'pending')
    assert.equal(await stale(), false)
    f.db.write({ ...f.space(), environments: [{ ...profile, ...change, revision: 3 }] })
    assert.equal(pending(), 'expired')
    assert.equal(await stale(), true)
    assert.throws(f.publish, /必过/)
    if ('steps' in change || 'allowTools' in change || 'allowExternal' in change)
      assert.throws(() => environment(f.space(), profile.id, [profile]), /收紧/)
    else assert.deepEqual(environment(f.space(), profile.id, [profile]), profile)
    f.db.write({ ...f.space(), environments: [profile] })
    assert.equal(pending(), 'expired')
    assert.throws(() => f.act({ op: 'review.decide', id, status: 'approved' }, reviewer), /失效/)
  }
})

test('QA-01 · 旧版评分不能替新规则放行，待审申请要求重提，旧报告仍可追溯', async (t) => {
  const f = fixture(t)
  const reviewer = f.invite('publisher')
  f.checkSet([candidateQuestions('')[0]])
  const batch = await f.batch()
  const id = f.act({
    op: 'agent.review',
    id: f.id,
    rev: f.agent().rev,
    audience: 'team',
    note: '旧版规则',
    reviewer,
  })
  const previous = '业务核对 1'
  const run = f.db.runs(f.team).find((r) => r.id === batch.results[0].runId)!
  f.db.saveRun(f.team, { ...run, qualityRuleVersion: previous })
  f.db.db
    .prepare("UPDATE quality SET body=? WHERE team=? AND kind='batch' AND id=?")
    .run(JSON.stringify({ ...batch, ruleVersion: previous }), f.team, batch.id)
  const space = f.space()
  space.reviews!.find((r) => r.id === id)!.proof!.ruleVersion = previous
  f.db.write(space)
  assert.equal(f.space().reviews!.find((r) => r.id === id)?.status, 'expired')
  assert.throws(f.publish, /必过/)
  const history = (await f.query({ op: 'history' })) as Batch[]
  assert.deepEqual(history[0].changed, ['评分规则'])
  assert.equal(history[0].results[0].actual, right)
  await f.batch()
  f.publish()
  assert.notEqual(f.agent().releases.at(-1)!.proof!.ruleVersion, previous)
})

test('QA-01 · 六题隔离批跑、模拟去重、无真实工具和历史会话、必过项阻止直接发布', async (t) => {
  const f = fixture(t)
  const questions = candidateQuestions('门店交接')
  questions[0].include = ['小林', '周二', '待确认']
  questions[0].rule!.expected = '不应送给答题模型的标准值'
  f.checkSet(questions)
  assert.throws(f.publish, /必过/)
  const bad = await f.batch(generator(wrong))
  assert.equal(bad.results[0].status, 'failed')
  assert.match(bad.results[0].hits.join(' '), /纸巾盘点/)
  assert.throws(f.publish, /必过/)
  let requests = 0
  const good = await f.batch(async (g) => {
    assert.equal(g.model.provider, 'local')
    assert.equal(g.endpoint, undefined)
    assert.deepEqual(g.history, [])
    assert.doesNotMatch(g.system + g.text, /不应送给答题模型的标准值/)
    return generator(answers[requests++])(g)
  })
  assert.equal(requests, 6)
  assert.equal(
    good.results.every((r) => r.passed),
    true,
    JSON.stringify(good.results),
  )
  assert.equal(good.results[5].receipt?.count, 1)
  assert.equal(f.db.db.prepare('SELECT COUNT(*) AS n FROM jobs').get()?.n, 0)
  const r = f.db.runs(f.team).find((r) => r.id === good.results[0].runId)!
  assert.equal(r.hash, trialHash(f.space(), f.agent().draft, f.id))
  assert.equal(r.checkStamp, fingerprint(f.agent().checks![0]))
  assert.equal(r.rev, f.agent().rev)
  assert.equal(r.checkRev, f.agent().checkRev)
  f.publish()
  assert.equal(f.agent().releases.at(-1)?.proof?.checks[0].runId, r.id)
  const metrics = (await f.board()).report.metrics
  assert.deepEqual(
    [metrics.total, metrics.trials, metrics.permissionPassed, metrics.toolPassed],
    [0, 12, 1, 1],
  )
  assert.equal(metrics.trialCost, 0.00012)
  const onlyTools = await f.query({ op: 'report', scenario: 'tool' })
  assert.ok(onlyTools && 'metrics' in onlyTools)
  assert.deepEqual(
    onlyTools.models.map((m) => m.id),
    ['local'],
  )
  assert.equal(onlyTools.metrics.trials, 2)
  assert.equal(onlyTools.metrics.permission, 0)
  const before = f.agent()
  f.act({ op: 'agent.save', id: f.id, rev: before.rev, config: { ...before.draft, prompt: '修订版本' } })
  assert.throws(f.publish, /必过/)
  const past = (await f.query({ op: 'history' })) as Batch[]
  assert.ok(past.every((b) => b.stale))
  assert.equal(past[0].results[0].actual, right)
})

test('QA-01 · 选做、未核验、并发修改、接收方和停止批次均由服务端把关', async (t) => {
  const f = fixture(t)
  const q = candidateQuestions('')[0]
  f.checkSet([{ ...q, required: false }])
  f.publish()
  f.checkSet([q])
  const failed = await f.batch(async () => {
    throw Error('模拟故障，原始信息禁止展示')
  })
  assert.equal(failed.results[0].status, 'unknown')
  assert.doesNotMatch(JSON.stringify(failed), /原始信息禁止展示/)
  assert.throws(f.publish, /必过/)
  const reader = f.invite()
  const input = { op: 'batch', confirm: true, rev: 1, checkRev: f.agent().checkRev }
  await assert.rejects(f.query(input, reader), denied)
  await assert.rejects(f.query({ ...input, checkRev: 0 }), /草稿已变化/)
  await assert.rejects(f.query({ ...input, confirm: false }), /脱敏/)
  const running = f.batch(async () => new Promise(() => {}))
  await assert.rejects(f.batch(), /正在试跑/)
  assert.deepEqual(await f.query({ op: 'progress' }), { total: 1, completed: 0, passed: 0 })
  await assert.rejects(f.query({ op: 'progress' }, reader), denied)
  await assert.rejects(f.query({ op: 'stop' }, reader), denied)
  await f.query({ op: 'stop' })
  assert.equal((await running).results[0].status, 'unknown')
  assert.equal(await f.query({ op: 'progress' }), null)
  const space = f.space()
  space.models.push('external')
  space.agents[0].draft.model = 'external'
  f.db.write(space)
  let calls = 0
  await assert.rejects(
    f.batch(async (g) => {
      calls++
      return generator(right)(g)
    }),
    denied,
  )
  assert.equal(calls, 0)
})

test('QA-06 · 复测按到期时段只跑一次，退步提醒、逐题成本和不同快照不可比', async (t) => {
  const f = fixture(t)
  const q = candidateQuestions('')[0]
  f.checkSet([q])
  const previous = await f.batch(generator(right), 1)
  assert.equal(f.db.runs(f.team).find((r) => r.id === previous.results[0].runId)?.qualityVersion, 1)
  await f.configure({ retestHours: 1 })
  const next = (await f.board()).policy.nextTest!
  assert.equal(await tickQuality(f.db, generator(wrong), next - 1), 0)
  const generate: Generate = async (g) => {
    g.usage?.(5, 4)
    return { text: wrong, tokens: 9 }
  }
  const [first, second] = await Promise.all([
    tickQuality(f.db, generate, next),
    tickQuality(f.db, generate, next),
  ])
  assert.equal(first + second, 1)
  assert.equal(await tickQuality(f.db, generate, next), 0)
  const current = ((await f.query({ op: 'history' })) as Batch[])[0]
  assert.equal(current.scheduled, true)
  assert.match(current.alert!, /新增错误/)
  assert.equal((await f.board()).notices.length, 1)
  const delta = compareBatches(previous, current)
  assert.equal(delta.results[0].addedError, true)
  assert.equal(delta.results[0].costChange, 0.000003)
  q.rule!.data = '第二份模拟快照'
  f.checkSet([q])
  const changed = await f.batch(generator(wrong), 1)
  const diff = compareBatches(previous, changed)
  assert.deepEqual(diff.differences, ['数据快照'])
  assert.equal(diff.results[0].addedError, false)
  assert.equal(diff.results[0].costChange, undefined)
  await tickQuality(f.db, generate, next + 3600000)
  assert.match((await f.board()).policy.warning!, /题集已变化/)
})

test('QA-05 / 06 · 复核权限到期时停止抽查，固定脱敏题仍按时复测，未计价不显示零元', async (t) => {
  const f = fixture(t)
  const reviewer = f.invite('editor')
  f.checkSet([candidateQuestions('')[0]])
  await f.configure({ normal: 100, reviewer, reviewHours: 1, retestHours: 1 })
  const policy = (await f.board()).policy
  const team = f.space()
  team.members.find((m) => m.id === reviewer)!.access = uid()
  f.db.write(team)
  const providers = f.db.providers
  f.db.providers = (id) =>
    providers(id).map((m) => ({ ...m, inputPrice: undefined, outputPrice: undefined, free: false }))
  let count = 0
  await tickQuality(
    f.db,
    (g) => {
      count++
      return generator(right)(g)
    },
    Math.max(policy.nextReview!, policy.nextTest!),
  )
  assert.equal(count, 1)
  const board = await f.board()
  assert.match(board.policy.warning!, /抽查未完成/)
  assert.equal(board.report.metrics.trials, 1)
  assert.equal(board.report.metrics.unpricedTrials, 1)
  assert.equal(reportRows(board.report.metrics).find(([key]) => key === '样例费用（元）')?.[1], '未计价')
  const report = ((await f.query({ op: 'history' })) as Batch[])[0]
  assert.equal(compareBatches(report, report).results[0].costChange, undefined)
})

test('QA-04 · 实际工作台反馈合并、跨团队隔离、授权后仅建一题、旧版复现新版通过后结案和通知', async (t) => {
  const f = fixture(t)
  const u = f.invite(),
    v = f.invite(),
    reviewer = f.invite('editor')
  const one = await f.send(u),
    two = await f.send(v)
  const count = f.agent().checks!.length
  const payload = { op: 'feedback', reason: '数据错误', runId: one.runId, suggestion: '建议仅报告人可见' }
  await assert.rejects(f.query(payload, reviewer), denied)
  await assert.rejects(f.query({ ...payload, team: f.other }), denied)
  await assert.rejects(f.query({ ...payload, reason: '不存在' }, u), /原因/)
  await f.query(payload, u)
  await f.query(payload, u)
  const issue = (await f.board()).issues[0]
  assert.equal(issue.count, 1)
  assert.equal(issue.canAdopt, false)
  assert.doesNotMatch(JSON.stringify(await f.board()), /建议仅报告人可见|原始内容仅本人可见|同一纠错问题/)
  assert.equal((await f.board(reviewer)).issues.length, 0)
  await assert.rejects(
    f.query({
      op: 'handle',
      id: issue.id,
      rev: issue.rev,
      action: 'accept',
      reason: '直接导入',
      confirm: true,
    }),
    denied,
  )
  await f.query({ ...payload, runId: two.runId, suggestion: '核实模拟库存', share: true }, v)
  const merged = (await f.board()).issues
  assert.equal(merged.length, 1)
  assert.equal(merged[0].count, 2)
  assert.deepEqual(merged[0].suggestions, ['核实模拟库存'])
  assert.equal(f.agent().checks!.length, count)
  await f.query({
    op: 'handle',
    id: issue.id,
    rev: merged[0].rev,
    action: 'assign',
    assignee: reviewer,
    reason: '请复查',
  })
  const assigned = (await f.board(reviewer)).issues[0]
  assert.equal(assigned.status, 'assigned')
  const accept = {
    op: 'handle',
    action: 'accept',
    id: issue.id,
    rev: assigned.rev,
    reason: '已用模拟数据核实',
    sample: {
      question: '模拟库存还有多少？',
      include: [],
      exclude: [],
      rule: { kind: 'exact', expected: '两盒' },
    },
    confirm: true,
    checkRev: 0,
  }
  await assert.rejects(f.query({ ...accept, confirm: false }, reviewer), denied)
  await f.query(accept, reviewer)
  await assert.rejects(f.query(accept, reviewer), /刷新/)
  assert.equal(f.agent().checks!.length, count + 1)
  const done = (await f.board()).issues[0]
  assert.equal(done.status, 'accepted')
  assert.equal(f.agent().checks!.at(-1)!.required, true)
  const close = { op: 'handle', action: 'close', id: done.id, rev: done.rev, reason: '回归已复核' }
  await assert.rejects(f.query(close), /修复版本/)
  await f.batch(generator('一盒'), 1)
  const a = f.agent()
  f.act({ op: 'agent.save', id: f.id, rev: a.rev, config: { ...a.draft, prompt: '按新标准答题' } })
  await f.batch(generator('两盒'))
  f.publish()
  await assert.rejects(f.query(close), /尚未通过/)
  await f.batch(generator('两盒'), 2)
  f.jobs.update(u, { op: 'delete', team: f.team, session: one.session })
  await assert.rejects(f.query(close), /反馈已变化/)
  const refreshed = (await f.board()).issues.find((row) => row.id === close.id)!
  assert.ok(refreshed.rev > close.rev)
  await f.query({ ...close, rev: refreshed.rev })
  const closed = (await f.board()).issues[0]
  assert.equal(closed.status, 'closed')
  assert.equal(closed.fixedVersion, 2)
  assert.notEqual(closed.fixed, closed.previous)
  assert.equal((await f.board(u)).notices.length, 0)
  assert.equal((await f.board(v)).notices.length, 1)
  assert.equal((await f.board(v)).issues[0].status, 'closed')
  assert.equal((await f.board(reviewer)).notices.length, 0)
  const audit = f.db.db.prepare('SELECT body FROM audit WHERE team=?').all(f.team)
  assert.doesNotMatch(JSON.stringify(audit), /核实模拟库存|原始内容仅本人可见|同一纠错问题|建议仅报告人可见/)
})

test('QA-05 · 明确接收方、只读脱敏字段、评审单记费用、分歧保留双方意见及最终核实结果', async (t) => {
  const f = fixture(t)
  const reader = f.invite(),
    editor = f.invite('editor')
  const job = await f.send(reader, '原始输入标记')
  const runId = job.runId
  await assert.rejects(f.query({ ...defaultPolicy(), op: 'policy' }, editor), denied)
  await f.configure({ reviewer: editor })
  const recipient = await f.query({ op: 'recipients', runId }, reader)
  assert.ok(recipient && 'reviewer' in recipient)
  await f.query({ op: 'sample' })
  const noAccess = (await f.board(editor)).reviews[0]
  assert.equal(noAccess.canRead, false)
  let sends = 0
  const ai: Generate = async (g) => {
    sends++
    assert.equal(g.model.id, 'local')
    assert.equal(g.endpoint, undefined)
    assert.deepEqual(JSON.parse(g.text), { question: '请比较竞品价格和来源', answer: '产品甲领先。' })
    assert.doesNotMatch(g.system + g.text, /原始输入标记|原始内容仅本人可见/)
    return generator(
      JSON.stringify({ dimensions: dimensions.map(() => ({ score: 85, reason: '表达清晰' })) }),
    )(g)
  }
  await assert.rejects(f.query({ op: 'ai', runId }, editor, ai), denied)
  await assert.rejects(f.query({ op: 'evidence', runId }, editor), denied)
  assert.equal(sends, 0)
  await f.query(
    {
      op: 'consent',
      runId,
      rev: 1,
      confirm: true,
      ai: true,
      question: '请比较竞品价格和来源',
      answer: '产品甲领先。',
    },
    reader,
  )
  await assert.rejects(f.query({ op: 'evidence', runId }), denied)
  const authorized = await f.query({ op: 'evidence', runId }, editor)
  assert.doesNotMatch(JSON.stringify(authorized), /原始输入标记|原始内容仅本人可见/)
  await f.query({ op: 'ai', runId }, editor, ai)
  const assessed = (await f.board(editor)).reviews[0]
  assert.equal(assessed.history[0].model, 'local')
  assert.match(assessed.history[0].dimensions[1].reason, /价格/)
  assert.match(assessed.history[0].dimensions[2].reason, /来源/)
  assert.equal(assessed.history[0].cost, 0.00001)
  assert.equal((await f.board()).report.metrics.accuracy, null)
  assert.equal((await f.board()).report.metrics.reviews, 1)
  assert.equal(
    f.db.db
      .prepare(
        "SELECT COUNT(*) AS n FROM billingCalls WHERE team=? AND json_extract(body,'$.purpose')='review'",
      )
      .get(f.team)?.n,
    1,
  )
  const opinion = {
    op: 'human',
    runId,
    accessStamp: assessed.accessStamp,
    dimensions: dimensions.map(() => ({ score: 95, reason: '人工逐项核实' })),
    verdict: 'verified',
    evidence: '复核人已核对模拟凭单',
  }
  await f.query(opinion, editor)
  const disputed = (await f.board(editor)).reviews[0]
  assert.equal(disputed.pending, true)
  const pending = (await f.board()).report.metrics
  assert.equal(pending.verified, 0)
  assert.equal(pending.auditGroups[0].differences, 1)
  await assert.rejects(f.query(opinion, editor), /分歧/)
  await f.query({ ...opinion, final: true, verdict: 'wrong', evidence: '模拟凭单与结论不一致' }, editor)
  const final = (await f.board(editor)).reviews[0]
  assert.equal(final.pending, false)
  assert.deepEqual(
    final.history.map((o) => o.kind),
    ['ai', 'human', 'final'],
  )
  const metrics = (await f.board()).report.metrics
  assert.deepEqual(
    [metrics.total, metrics.verified, metrics.wrong, metrics.accuracy, metrics.coverage],
    [1, 1, 1, 0, 1],
  )
  await f.query({ op: 'consent', runId, revoke: true }, reader)
  await assert.rejects(f.query({ op: 'ai', runId }, editor, ai), denied)
  await assert.rejects(f.query({ op: 'evidence', runId }, editor), denied)
  assert.equal(sends, 1)
  assert.equal((await f.board(editor)).reviews[0].history.length, 0)
  assert.equal((await f.board()).report.metrics.verified, 0)
  await f.query(
    {
      op: 'consent',
      runId,
      rev: 1,
      confirm: true,
      ai: true,
      question: '请比较竞品价格和来源',
      answer: '产品甲领先。',
    },
    reader,
  )
  const renewed = (await f.board(editor)).reviews[0]
  assert.notEqual(renewed.accessStamp, assessed.accessStamp)
  assert.equal(renewed.history.length, 0)
  await assert.rejects(f.query({ ...opinion, accessStamp: assessed.accessStamp }, editor), /授权副本已变化/)
  await assert.rejects(f.query({ ...opinion, accessStamp: undefined }, editor), /授权副本已变化/)
  assert.equal((await f.board()).report.metrics.verified, 0)
  const changed = f.space()
  changed.modelStamps = { ...changed.modelStamps, local: 1234 }
  f.db.write(changed)
  assert.equal((await f.board(editor)).reviews[0].canAI, false)
  await assert.rejects(f.query({ op: 'ai', runId }, editor, ai), denied)
  assert.equal(sends, 1)
})

test('QA-06 · 正式回答千条、去重、样本量与导出一致，排除评审、草稿、子调用、未完结和其他团队', async (t) => {
  const f = fixture(t)
  const reader = f.invite()
  const start = Date.now() - 2000
  const run: Run = {
    id: uid(),
    user: f.user,
    by: '本机测试',
    agentId: f.id,
    agent: '交接',
    at: start,
    v: 1,
    rev: 1,
    model: '模拟本机模型',
    modelId: 'local',
    status: 'done',
    skills: [],
    mcp: [],
    ms: 10,
    tokens: 3,
    cost: 0.1,
  }
  f.db.atomic(() => {
    for (let i = 0; i < 1000; i++) {
      const r: Run = { ...run, id: 'answer-' + i, at: start + i }
      if (i < 250)
        r.verification = {
          status: i < 190 ? 'verified' : i < 200 ? 'wrong' : 'unknown',
          at: start + i,
          details: ['仅有权人可读'],
        }
      f.db.saveRun(f.team, r)
    }
    f.db.saveRun(f.other, { ...run, id: uid() })
    f.db.saveRun(f.team, { ...run, id: uid(), qualityKind: 'review' })
    f.db.saveRun(f.team, { ...run, id: uid(), v: null })
    f.db.saveRun(f.team, { ...run, id: uid(), parent: 'answer-0' })
    f.db.saveRun(f.team, { ...run, id: uid(), status: 'waiting' })
  })
  const board = await f.board(),
    m = board.report.metrics
  assert.deepEqual(
    [m.total, m.verified, m.correct, m.wrong, m.unknown, m.unchecked, m.unresolved],
    [1000, 200, 190, 10, 50, 750, 800],
  )
  assert.deepEqual([m.accuracy, m.coverage, m.ms, m.cost], [0.95, 0.2, 10, 100])
  const output = await f.query({ op: 'export' })
  assert.ok(output && 'rows' in output)
  assert.deepEqual(output.rows.slice(1, 1 + reportRows(m).length), reportRows(m))
  assert.doesNotMatch(JSON.stringify(output), /仅有权人可读|answer-/)
  await assert.rejects(f.query({ op: 'export' }, reader), denied)
  assert.equal((await f.board(reader)).report.metrics.total, 0)
  for (const [filters, total] of [
    [{ to: start + 199 }, 200],
    [{ version: 2 }, 0],
    [{ scenario: 'tool' }, 0],
    [{ model: 'local' }, 1000],
  ] as const) {
    const report = await f.query({ op: 'report', ...filters })
    assert.ok(report && 'metrics' in report)
    assert.equal(report.metrics.total, total)
  }
  const r = { ...run, id: 'answer-190' }
  recordQuality(f.db, f.team, r, '', '', { status: 'verified', at: Date.now(), details: [] })
  recordQuality(f.db, f.team, r, '', '', { status: 'wrong', at: start, details: [] })
  assert.equal((await f.board()).report.metrics.correct, 191)
  recordQuality(f.db, f.team, { ...run, id: 'answer-191' }, '', '', {
    status: 'verified',
    at: start + 191,
    details: [],
  })
  assert.equal((await f.board()).report.metrics.correct, 192)
  assert.equal(qualityMetrics([]).accuracy, null)
})

test('QA-05 · 风险抽样范围、定时检查人工标注、超时、停用与处理中撤销授权', async (t) => {
  const f = fixture(t)
  const reader = f.invite()
  const normal = await f.send(reader, '普通'),
    low = await f.send(reader, '低分'),
    complaint = await f.send(reader, '投诉'),
    unknown = await f.send(reader, '待查')
  f.act({ op: 'rating', id: low.runId, rating: 'bad' }, reader)
  await f.query({ op: 'feedback', runId: complaint.runId, reason: '编造' }, reader)
  const run = f.db.runs(f.team).find((r) => r.id === unknown.runId)!
  recordQuality(f.db, f.team, run, '', '', { status: 'unknown', at: Date.now(), details: [] })
  await f.configure({ reviewHours: 1, normal: 0 })
  await f.query({ op: 'sample' })
  const sampled = (await f.board()).reviews
  assert.deepEqual(sampled.map((r) => r.risk).sort(), ['complaint', 'low', 'unknown'])
  assert.ok(!sampled.some((r) => r.id === normal.runId))
  const runId = complaint.runId
  const consent = {
    op: 'consent',
    runId,
    rev: 1,
    confirm: true,
    ai: true,
    question: '核对样例',
    answer: '脱敏副本',
  }
  await f.query(consent, reader)
  const { runReview } = await import('../../../src/modules/quality/quality-review.ts')
  const { context } = await import('../../../src/modules/quality/quality-data.ts')
  const response = await runReview(context(f.db, f.user, f.team), runId, {
    generate: async () => new Promise(() => {}),
    timeout: 5,
  })
  assert.match(response?.error || '', /超时/)
  assert.equal(response?.history.length, 0)
  assert.equal((await f.board()).report.metrics.verified, 0)
  const human = {
    op: 'human',
    runId,
    accessStamp: response.accessStamp,
    dimensions: dimensions.map(() => ({ score: 45, reason: '缺信息' })),
    verdict: 'unknown',
    evidence: '无法核对',
  }
  await f.query(human)
  let requests = 0
  const ai: Generate = async (g) => {
    requests++
    return generator(
      JSON.stringify({ dimensions: dimensions.map(() => ({ score: 85, reason: '结构符合' })) }),
    )(g)
  }
  const due = (await f.board()).policy.nextReview!
  await tickQuality(f.db, ai, due)
  assert.equal(requests, 1)
  const row = (await f.board()).reviews.find((r) => r.id === runId)!
  assert.equal(row.pending, true)
  assert.equal(row.history.at(-1)?.score, 85)
  assert.equal((await f.board()).report.metrics.accuracy, null)
  await tickQuality(f.db, ai, due + 3600000)
  assert.equal(requests, 1)
  await f.query({ ...human, final: true })
  const delayed: Generate = async (g) => {
    await f.query({ op: 'consent', runId, revoke: true }, reader)
    return ai(g)
  }
  await f.query({ op: 'ai', runId }, f.user, delayed)
  const after = (await f.board()).reviews.find((r) => r.id === runId)!
  assert.equal(after.history.length, 0)
  assert.equal(after.canRead, false)
  const space = f.space()
  space.business = {
    revision: 1,
    rules: [],
    stops: [{ kind: 'agent', key: f.id, at: Date.now(), by: f.user, reason: '暂停' }],
  }
  f.db.write(space)
  await assert.rejects(f.batch(ai), denied)
  await assert.rejects(f.query(consent, reader), denied)
  assert.equal(requests, 2)
})

test('QA-04 / SEC-06 · 本人工号委托仅记录分类，管理人员、其他使用者与评审模型无权读取或接收', async (t) => {
  const f = fixture(t)
  const { confirmTrialFixture } = await import('../../../../../tests/helpers/employee-trial.ts')
  const reader = f.invite(),
    other = f.invite()
  const create = (x: Action, who = f.user) =>
    f.jobs.staff.handle(who, { team: f.team, ...x }) as { id: string }
  const { id: staff } = create({
    op: 'profile',
    stamp: f.db.state(f.user, f.team).staffStamp,
    name: '虚构业务员',
    title: '交接',
    department: '模拟组',
    duties: '汇总',
    manager: f.user,
    dispatchers: [reader, other],
    agents: [f.id],
  })
  confirmTrialFixture(f.jobs, f.user, f.team, staff, f.id)
  create({ op: 'status', staff, rev: 1, status: 'active' })
  const { id } = create(
    {
      op: 'create',
      staff,
      agent: f.id,
      lane: 'personal',
      title: '私人委托标记',
      text: '不得披露的个人原文',
      nonce: uid(),
      deadline: Date.now() + 3600000,
    },
    reader,
  )
  f.jobs.pump()
  for (let i = 0; i < 100 && f.jobs.staff.caseFile(f.team, id).status === 'working'; i++) await wait(5)
  const c = f.jobs.staff.caseFile(f.team, id)
  const j = f.jobs.staff.job(c, c.job!)
  assert.equal(j.status, 'done', j.error)
  const runId = j.runId!
  const request = { op: 'feedback', reason: '遗漏', runId }
  await assert.rejects(f.query({ ...request, suggestion: '不得披露的个人原文', share: true }, reader), denied)
  await f.query(request, reader)
  await assert.rejects(f.query({ op: 'evidence', runId }), denied)
  await assert.rejects(f.query(request, other), denied)
  await assert.rejects(f.query({ op: 'consent', runId, confirm: true, ai: true }, reader), denied)
  assert.equal((await f.board(reader)).issues[0].private, true)
  assert.equal((await f.board()).issues.length, 0)
  assert.equal((await f.board()).report.metrics.total, 0)
  await f.configure()
  await f.query({ op: 'sample' })
  assert.equal((await f.board()).reviews.length, 0)
  const stored = f.db.db.prepare('SELECT body FROM quality WHERE team=?').all(f.team)
  assert.doesNotMatch(JSON.stringify(stored), /私人委托标记|不得披露的个人原文|原始内容仅本人可见/)
  const expired = { ...c, delegatedUntil: Date.now() - 1 }
  f.db.db
    .prepare('UPDATE staffCases SET body=? WHERE team=? AND id=?')
    .run(JSON.stringify(expired), f.team, c.id)
  await assert.rejects(f.query(request, reader), denied)
  assert.equal((await f.board(reader)).issues.length, 0)
})
