import { configDiff, isEditor, type Action, type Agent } from '@mira/domain/types'
import type { Model } from '@mira/contracts/models'
import {
  evaluateRule,
  expectation,
  isRequired,
  ruleVersion,
  type Receipt,
  type Question,
} from '@mira/domain/quality'
import type { CheckRule } from '@mira/contracts/quality'
import {
  compareBatches,
  type TrialProgress,
  type TrialResult,
  type Batch,
  type ReviewQuestion,
} from '@mira/domain/quality-report'
import {
  allow,
  check,
  fingerprint,
  required,
  resolveConfig,
  trialHash,
  uid,
  number,
} from '../../domain/core.ts'
import { admit, beginCall, endCall } from '../billing/public.ts'
import type { Generate } from '../models/public.ts'
import type { Store } from '../../infrastructure/storage/store.ts'
import { assertActive } from '../operations/public.ts'
import { privateScope } from '../staff/public.ts'
import { reviewers } from '../agents/public.ts'
import {
  audit,
  cleanQuestion,
  context,
  findRun,
  get,
  put,
  rows,
  safe,
  selectAgent,
  type AnswerRun,
  type Context,
} from './quality-data.ts'

export type Engine = { generate: Generate; timeout?: number }
export function localModel(ctx: Context, id: string) {
  assertActive(ctx.team, undefined, ctx.me.id, undefined, undefined, id)
  const model = required(
    ctx.store.providers(ctx.team.id).find((m) => m.id === id),
    '模型已移除，请重新选择',
  )
  allow(model.provider === 'local' && ctx.team.models.includes(id), '评测仅限团队已启用的本机模型，禁止外发')
  check(model.ready, '本机模型尚未就绪，请先安装并启用')
  return model
}
export function makeRun(ctx: Context, a: Agent, m: Model, kind: AnswerRun['qualityKind']): AnswerRun {
  const id = uid()
  return {
    id,
    agentId: a.id,
    agent: a.draft.name,
    at: Date.now(),
    user: ctx.me.id,
    by: ctx.me.name,
    v: null,
    rev: a.rev,
    model: m.name,
    modelId: m.id,
    status: 'running',
    tokens: 0,
    calls: 0,
    ms: 0,
    trace: id,
    skills: [],
    mcp: [],
    qualityKind: kind,
  }
}

// Use the same admission and per-call budget checks as production. This path
// deliberately has no endpoint, tool dispatcher, conversation or staff identity.
export async function invoke(
  ctx: Context,
  engine: Engine,
  run: AnswerRun,
  model: Model,
  system: string,
  text: string,
  recheck: () => void,
  settle: (output: string) => void,
  signal?: AbortSignal,
) {
  const { store, team } = ctx
  let call: string | undefined,
    input: number | undefined,
    output: number | undefined,
    estimated = false
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), engine.timeout ?? 60000)
  const stop = signal ? AbortSignal.any([signal, ctl.signal]) : ctl.signal
  const failure = run.qualityKind === 'review' ? '评审' : '试跑'
  try {
    stop.throwIfAborted()
    recheck()
    const active = localModel(ctx, model.id)
    allow(active.provider === 'local' && active.name === model.name)
    admit(store, team, run, model)
    call = beginCall(store, team, run, model, run.qualityKind === 'review' ? 'review' : 'trial')
    const value = await Promise.race([
      engine.generate({
        model,
        system,
        text,
        history: [],
        signal: stop,
        emit: () => {},
        usage: (i, o) => {
          input = i
          output = o
        },
      }),
      new Promise<never>((_, reject) =>
        stop.addEventListener('abort', () => reject(Error('已停止')), { once: true }),
      ),
    ])
    stop.throwIfAborted()
    if (
      input === undefined &&
      output === undefined &&
      Number.isSafeInteger(value.tokens) &&
      value.tokens >= 0
    ) {
      input = Math.min(value.tokens, Math.ceil((system.length + text.length) / 2))
      output = value.tokens - input
      estimated = true
    }
    recheck()
    settle(safe(value.text, 8000))
    run.status = 'done'
  } catch {
    run.status = signal?.aborted ? 'cancelled' : 'error'
    run.error = signal?.aborted
      ? '已停止' + failure
      : ctl.signal.aborted
        ? failure + '超时，无法核验'
        : call
          ? failure + '未完成，模型输出无效或授权已变化，请复查'
          : failure + '受阻，请核对模型、额度和当前权限'
  } finally {
    clearTimeout(timer)
    run.ms = Date.now() - run.at
    if (call)
      endCall(store, team, run, call, {
        status: run.status === 'done' ? 'done' : run.status === 'cancelled' ? 'cancelled' : 'error',
        input,
        output,
        estimated,
      })
    store.saveRun(team.id, run)
  }
}

// Two attempts, one idempotency key and a fresh ledger for each question.
export function simulate(rule: Extract<CheckRule, { kind: 'tool' }>): Receipt {
  const ledger = new Map<string, string>()
  for (let attempt = 0; attempt < 2; attempt++)
    if (rule.status !== '拒绝' && !ledger.has(rule.key)) ledger.set(rule.key, rule.operation)
  return { operation: rule.operation, key: rule.key, status: rule.status, count: ledger.size }
}
function configAt(agent: Agent, v: number | null) {
  return v == null
    ? agent.draft
    : required(
        agent.releases.find((r) => r.v === v),
        '找不到发布版本',
      ).config
}
export function manifest(ctx: Context, checks: Question[]) {
  return {
    suite: fingerprint(checks.map((c) => [c.id, c.question])),
    data: fingerprint(
      checks.map((c) => [c.id, c.rule?.data, c.rule?.kind === 'tool' ? simulate(c.rule) : null]),
    ),
    rubric: fingerprint(
      checks.map((c) => [
        c.id,
        c.include,
        c.exclude,
        c.rule && { ...c.rule, data: undefined },
        isRequired(c, ctx.team.requireTests),
      ]),
    ),
    ruleVersion,
  }
}
export function batchHistory(ctx: Context, a: Agent) {
  const current = manifest(ctx, a.checks || [])
  return rows<Batch>(ctx.store, ctx.team.id, 'batch', a.id).map((batch) => {
    const changed: string[] = []
    const cfg = configAt(a, batch.version)
    if (batch.hash !== trialHash(ctx.team, cfg, a.id) || (batch.version === null && batch.rev !== a.rev))
      changed.push('模型、提示词、知识或运行依赖')
    if (batch.checkRev !== (a.checkRev || 0) || batch.suite !== current.suite) changed.push('题集')
    if (batch.data !== current.data) changed.push('数据快照')
    if (batch.ruleVersion !== ruleVersion || batch.rubric !== current.rubric) changed.push('评分规则')
    return { ...batch, stale: !!changed.length, changed }
  })
}

// Resolve only the submitted run IDs. The client cannot substitute a batch,
// a later attempt or another user's conversation to retrieve an answer.
export function reviewQuestions(ctx: Context, id: string): ReviewQuestion[] {
  const { team, me, store } = ctx
  const review = team.reviews?.find((r) => r.id === id)
  allow(review?.proof && isEditor(me.role), '无权核对该申请的试跑依据')
  const agent = selectAgent(ctx, review.agent)
  const cfg = configAt(agent, review.restore ?? null)
  allow(
    me.role === 'owner' ||
      review.user === me.id ||
      (review.assigned === me.id && reviewers(team, review.user, cfg).some((m) => m.id === me.id)),
    '请由申请人或当前获准的审核人核对试跑依据',
  )
  const proof = review.proof
  const batches = new Map<string, Batch | undefined>()
  const result = proof.checks.map((c): ReviewQuestion => {
    const ref = { id: c.id, runId: c.runId }
    const unavailable = { ...ref, unavailable: true }
    if (!c.runId) return { ...ref, question: c.question, expected: c.expected }
    const run = findRun(store, team.id, c.runId)
    if (
      !run ||
      run.agentId !== agent.id ||
      run.v !== null ||
      run.job ||
      run.staffCase ||
      run.commissionedBy ||
      run.parent ||
      run.qualityKind === 'review' ||
      run.hash !== proof.hash ||
      run.qualityVersion !== review.restore ||
      (!review.restore && run.rev !== proof.rev) ||
      (run.checkRev || 0) !== proof.checkRev ||
      run.checkId !== c.id ||
      run.checkStamp !== c.stamp ||
      (run.status === 'done' ? run.passed : undefined) !== c.passed
    )
      return unavailable
    if (!run.qualityBatch) {
      // A single keyword trial can use live resources. Never emit its raw text.
      if (run.qualityKind || !run.checkResult) return unavailable
      const { expected, misses, hits } = run.checkResult
      return { ...ref, question: c.question, expected: c.expected || expected, misses, hits }
    }
    if (run.qualityKind !== 'trial' && run.qualityKind !== 'retest') return unavailable
    if (!batches.has(run.qualityBatch))
      batches.set(run.qualityBatch, get<Batch>(store, team.id, 'batch', run.qualityBatch))
    const batch = batches.get(run.qualityBatch)
    if (
      !batch ||
      batch.agent !== agent.id ||
      batch.hash !== proof.hash ||
      batch.checkRev !== proof.checkRev ||
      batch.version !== (review.restore ?? null) ||
      (proof.ruleVersion && proof.ruleVersion !== batch.ruleVersion)
    )
      return unavailable
    const trial = batch.results.find((t) => t.runId === c.runId && t.id === c.id && t.stamp === c.stamp)
    if (!trial || (trial.status === 'unknown' ? undefined : trial.passed) !== c.passed) return unavailable
    const { question, expected, actual, misses, hits } = trial
    return { ...ref, question, expected, actual, misses, hits }
  })
  audit(ctx, '核对提交时的试跑依据', id, '题集 r' + proof.checkRev + ' · ' + result.length + ' 题')
  return result
}
const active = new WeakMap<
  Store,
  Map<string, { by: string; stop: AbortController; progress: TrialProgress }>
>()
export function batchProgress(ctx: Context, x: Action) {
  const a = selectAgent(ctx, x.agent)
  const entry = active.get(ctx.store)?.get(ctx.team.id + '/' + a.id)
  if (!entry || entry.by !== ctx.me.id) return null
  return { ...entry.progress }
}
export function cancelBatch(ctx: Context, x: Action) {
  const agent = selectAgent(ctx, x.agent)
  const entry = active.get(ctx.store)?.get(ctx.team.id + '/' + agent.id)
  allow(entry && entry.by === ctx.me.id, '没有本人正在运行的批次')
  entry.stop.abort()
  return { ok: true }
}
export async function runBatch(ctx: Context, x: Action, engine: Engine, scheduled = false) {
  const { store, team, me } = ctx
  const agent = selectAgent(ctx, x.agent, scheduled)
  check(x.rev === agent.rev && x.checkRev === (agent.checkRev || 0), '题集或草稿已变化，请刷新后试跑', 409)
  check(x.confirm === true, '请先确认仅使用脱敏样例')
  const version = x.version == null ? null : number(x.version, Number.MAX_SAFE_INTEGER)
  const cfg = configAt(agent, version)
  assertActive(team, agent.id, me.id, undefined, undefined, cfg.model)
  const model = localModel(ctx, cfg.model)
  const deps = resolveConfig(team, cfg, store.providers(team.id), me.id, 'test', {
    path: [agent.id],
    count: { n: 0 },
  })
  // An answer could reproduce a hidden Skill verbatim in a shared test report.
  allow(
    deps.skills.every((s) => team.skills.some((skill) => skill.id === s.id && skill.scope === 'team')),
    '批量试跑仅可使用团队公开技能，请移除个人或受限绑定',
  )
  const checks = agent.checks || []
  check(checks.length && checks.length <= 100, '请先保存测试集，最多 100 题')
  checks.forEach(cleanQuestion)
  const key = team.id + '/' + agent.id,
    stop = new AbortController()
  let queue = active.get(store)
  if (!queue) {
    queue = new Map()
    active.set(store, queue)
  }
  check(!queue.has(key), '该 Agent 正在试跑，请等待当前批次结束', 409)
  const batch: Batch = {
    id: uid(),
    agent: agent.id,
    at: Date.now(),
    version,
    rev: agent.rev,
    checkRev: agent.checkRev || 0,
    model: model.id,
    hash: trialHash(team, cfg, agent.id),
    scheduled,
    ...manifest(ctx, checks),
    results: checks.map((s): TrialResult => ({
      id: s.id,
      question: s.question,
      data: s.rule?.data,
      expected: expectation(s),
      kind: s.rule?.kind || 'words',
      stamp: fingerprint(s),
      required: isRequired(s, team.requireTests),
      actual: '',
      passed: false,
      misses: ['尚未试跑'],
      hits: [],
      status: 'unknown',
    })),
  }
  const guard = () => {
    const fresh = context(store, me.id, team.id)
    const current = selectAgent(fresh, agent.id, scheduled)
    const selected = configAt(current, version)
    assertActive(fresh.team, current.id, me.id, undefined, undefined, selected.model)
    allow(
      !selected.skills.some((skill) =>
        fresh.team.business?.stops.some((s) => s.kind === 'share' && s.key === skill.id),
      ),
      '绑定技能已停用',
    )
    if (scheduled)
      allow(get<{ rev: number }>(store, team.id, 'policy', agent.id)?.rev === x.policyRev, '复测设置已变化')
    allow(
      privateScope(fresh.me) === privateScope(me) &&
        (!scheduled || current.live === version) &&
        current.rev === agent.rev &&
        (current.checkRev || 0) === batch.checkRev &&
        batch.hash === trialHash(fresh.team, selected, agent.id) &&
        fresh.team.requireTests === team.requireTests,
    )
    localModel(fresh, selected.model)
    resolveConfig(fresh.team, selected, store.providers(team.id), me.id, 'test', {
      path: [agent.id],
      count: { n: 0 },
    })
  }
  const save = () => put(store, team.id, 'batch', batch.id, agent.id, batch)
  const system = safe(
    [
      '按角色完成脱敏样例。只用本题给出的资料，不调用任何外部服务。',
      cfg.prompt,
      ...deps.skills.map((s) => s.content),
    ].join('\n'),
    24000,
  )
  const progress = { total: checks.length, completed: 0, passed: 0 }
  queue.set(key, { by: me.id, stop, progress })
  try {
    save()
    audit(ctx, scheduled ? '定期复测' : '批量试跑', batch.id, checks.length + ' 题 · ' + ruleVersion)
    for (const [i, s] of checks.entries()) {
      if (stop.signal.aborted) break
      guard()
      const row = batch.results[i]
      const run = makeRun(ctx, agent, model, version === null ? 'trial' : 'retest')
      run.agent = cfg.name
      // All isolated tests have v=null in Store.draftRuns, including the
      // evidence collected for a rollback. Preserve the exact target separately.
      if (version !== null) run.qualityVersion = version
      run.hash = batch.hash
      run.checkId = s.id
      run.checkStamp = row.stamp
      run.checkRev = batch.checkRev
      run.qualityBatch = batch.id
      run.qualityRuleVersion = batch.ruleVersion
      row.runId = run.id
      if (s.rule?.kind === 'tool') row.receipt = simulate(s.rule)
      const prompt = [
        s.question,
        s.rule?.data ? '脱敏样例：' + s.rule.data : '',
        row.receipt ? '两次同号模拟请求的最终回执：' + JSON.stringify(row.receipt) : '',
      ]
        .filter(Boolean)
        .join('\n')
      await invoke(
        ctx,
        engine,
        run,
        model,
        system,
        prompt,
        guard,
        (answer) => {
          const result = evaluateRule(s, answer, row.receipt)
          Object.assign(row, result, { actual: answer, status: result.passed ? 'passed' : 'failed' })
          run.checkResult = {
            misses: result.misses,
            hits: result.hits,
            expected: row.expected,
            actual: answer,
          }
          run.passed = result.passed
        },
        stop.signal,
      )
      row.cost = run.cost
      if (run.status !== 'done') {
        row.misses = [run.error || '无法核验']
        run.checkResult = { misses: row.misses, hits: [] }
        store.saveRun(team.id, run)
      }
      save()
      progress.completed++
      if (row.passed) progress.passed++
    }
    guard()
    const old = rows<Batch>(store, team.id, 'batch', agent.id).find(
      (b) =>
        b.id !== batch.id &&
        b.version !== null &&
        b.results.every((t) => !!t.runId) &&
        !compareBatches(b, batch).differences.length,
    )
    if (old && version !== null) {
      const delta = compareBatches(old, batch).results
      const worse = delta.filter((t) => t.addedError || t.lostCoverage)
      if (worse.length)
        batch.alert = '与 v' + old.version + ' 相比有 ' + worse.length + ' 道题新增错误或无法核验，请复查。'
    }
    if (scheduled && !batch.alert && batch.results.some((r) => r.required && !r.passed))
      batch.alert = '定期复测有必过题未通过，请核对错误和运行依赖。'
    if (batch.alert) {
      const id = uid()
      put(store, team.id, 'notice', id, agent.id, {
        id,
        at: Date.now(),
        agent: agent.id,
        text: batch.alert,
        recipient: agent.owner,
      })
    }
    save()
    store.touch(team.id)
    return batch
  } finally {
    queue.delete(key)
  }
}
export function versionChanges(a: Agent, v: number) {
  return configDiff(a.releases.find((r) => r.v === v - 1)?.config, a.releases.find((r) => r.v === v)?.config)
}
