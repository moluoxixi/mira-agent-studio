import type { RunEvent, ChatRequest, Turn } from '@mira/contracts/sessions'
import { verifyAnswer, verificationSummary } from '../verification/public.ts'
import { isEditor, examine, type Run } from '@mira/domain/types'
import { allow, AppError, check, fingerprint, required, text, uid } from '@mira/runner/guards'
import type { Store } from '../../infrastructure/storage/store.ts'
import { generate, type Generate } from '../models/public.ts'
import { registerCapabilities } from '../agents/public.ts'
import { protectDistributedSteps } from '../skills/public.ts'
import { Program, Suspension } from '../operations/public.ts'
import { environment } from '../execution/public.ts'
import { harnessNames } from '@mira/domain/execution'
import { LocalQueue } from '../../infrastructure/queue/queue.ts'
import type { Runner, ExecutionLease } from '@mira/runner/sandbox'
import { recordQuality } from '../quality/public.ts'
import { expectation } from '@mira/domain/quality'
import { admit, reserveCall, beginExternal, endExternal } from '../billing/public.ts'
import { CancelRemote } from '../../protocols/public.ts'
import { verifyPolicyAnswer, excerpt } from '../knowledge/public.ts'
import { isLibrary } from '@mira/domain/knowledge'
import type { Origin } from '@mira/contracts/knowledge'
import type { ResourceFile } from '@mira/contracts/files'
import { resolveRun, depth, type Execution, type Send } from './context.ts'
import { modelGateway } from './model.ts'
import { collaborate } from './collaboration.ts'
import { lookupGate, MissingLookup } from './lookup.ts'
import { prepareAnswer } from './answer.ts'
export type { Send } from './context.ts'

type Memory = {
  scope: string
  messages: Turn[]
  time: number
  request: Pick<ChatRequest, 'team' | 'mode' | 'id' | 'rev'>
  runs: string[]
}
const threadScope = (scope: string, exec: Execution) =>
  fingerprint([scope, exec.login, exec.staff?.caseId, exec.staff?.delegated, exec.parentTask])
const retention = 30 * 60 * 1000

export class Runtime {
  store: Store
  generate: Generate
  private history = new Map<string, Memory>()
  private children = new Map<string, AbortController>()
  cancelChild(id: string) {
    const ctl = required(this.children.get(id), '子任务已结束或正在安全暂停')
    ctl.abort(new CancelRemote())
  }
  private active = new Map<string, number>()
  busy(user: string, team?: string) {
    const n = this.active.get(user) || 0
    if (!n || !team) return n > 0
    try {
      const state = this.store.space(user, team).team
      return n >= (state.quotas?.find((q) => q.scope === 'member' && q.id === user)?.concurrent || 1)
    } catch {
      return true
    }
  }
  canStart(user: string, request: ChatRequest) {
    if (this.busy(user, request.team)) return false
    if (!this.sandbox) return true
    try {
      const { team, config } = this.resolve(user, request)
      return this.sandbox.available(depth(team, config))
    } catch {
      return true
    } // Let execution record invalid configuration or revoked access.
  }
  private queue = new LocalQueue()
  private sandbox?: Runner
  private timeout: number
  constructor(
    store: Store,
    model = generate,
    sandbox?: Runner,
    timeout = Number(process.env.MIRA_RUN_TIMEOUT_MS || 120000),
  ) {
    check(
      Number.isInteger(timeout) && timeout >= 1000 && timeout <= 120000,
      '运行超时需为 1000 到 120000 毫秒',
    )
    this.timeout = timeout
    this.sandbox = sandbox
    this.store = store
    this.generate = model
  }
  clearExpired() {
    for (const [id, t] of this.history) if (t.time + retention < Date.now()) this.history.delete(id)
  }
  // Read only the turns retained for follow-ups. Copying never refreshes their
  // expiry or persists an answer. The caller applies export policy separately.
  previewTurns(user: string, login: string, teamId: string, thread: string) {
    this.clearExpired()
    const prior = this.history.get(thread)
    const unavailable = '原会话已失效或权限发生变化，请重新试跑'
    allow(prior && prior.request.team === teamId, unavailable)
    try {
      const { team, config, scope, a } = this.resolve(user, { ...prior.request, text: '' })
      allow(threadScope(scope, { login }) === prior.scope, unavailable)
      const turns = prior.runs.map((id, i) => ({ id, answer: prior.messages[2 * i + 1].text }))
      return { team, agent: a.id, config, turns }
    } catch (e) {
      if (e instanceof AppError) throw new AppError(unavailable, 403)
      throw e
    }
  }
  resolve(
    user: string,
    q: ChatRequest,
    exec: Pick<Execution, 'staff' | 'parentSkills' | 'environments'> = {},
  ) {
    return resolveRun(this.store, user, q, exec)
  }
  async run(
    user: string,
    q: ChatRequest,
    abort: AbortSignal,
    deliver: Send,
    checkSession?: () => void,
    exec: Execution = {},
  ) {
    this.store.control?.assertOnline()
    const resolved = this.resolve(user, q, exec)
    const { a, team, me, config, deps, hash, scope, sample, needsApproval } = resolved
    // A draft and its nested, non-operational previews are one editor trial.
    // This flag is propagated only by the worker, never from a browser payload.
    allow(Boolean(me.digital) === Boolean(exec.staff), '数字员工必须使用已授权的工作事项')
    const nestedTrial = exec.draftTrial && exec.parent && !q.operation && isEditor(me.role)
    allow(!needsApproval || exec.approval || nestedTrial, '该任务需要审批，请从对话工作台提交')
    check(
      q.previewDelivery === undefined ||
        (q.mode === 'draft' && !exec.job && ['complete', 'stream'].includes(q.previewDelivery)),
      '只有草稿试跑可以临时切换回复方式',
    )
    const complete = (q.previewDelivery ?? config.delivery) === 'complete'
    let pendingContext: Extract<RunEvent, { type: 'context' }> | undefined
    // Hold the evidence along with the body. Progress contains no model text,
    // tool arguments or retrieved excerpts and can travel independently.
    const send: Send = (event) => {
      if (event.type === 'phase' && !exec.liveProgress && !config.delivery && !q.previewDelivery) return
      if (complete) {
        if (event.type === 'text') return
        if (event.type === 'context') {
          pendingContext = event
          return
        }
        if (event.type === 'done' && pendingContext) deliver(pendingContext)
      }
      deliver(event)
    }
    const phase = (phase: import('@mira/contracts/sessions').RunPhase) =>
      send({ type: 'phase', phase, at: Date.now() })
    const mode = config.execution || 'answer'
    const planning = mode !== 'answer'
    const chosen = environment(team, config.environment, exec.environments)
    const profile = {
      ...chosen,
      allowTools: chosen.allowTools && exec.tools !== false,
      allowExternal: chosen.allowExternal && exec.external !== false,
    }
    check(
      this.sandbox || (!planning && profile.engine === 'dsh' && profile.sandbox === 'default'),
      '需要启用独立沙箱才能使用此运行环境或执行模式',
      503,
    )
    if (planning || profile.enforceAll || exec.external === false) {
      allow(profile.allowExternal || deps.model.provider === 'local', '运行环境未授权使用外部模型')
      if (!profile.allowExternal && (mode !== 'auto' || profile.enforceAll))
        allow(
          !deps.bindings.some(
            ({ service: s }) =>
              s.type === 'http' || (s.index?.active ?? (s.type === 'ragflow' || s.type === 'external')),
          ),
          '此环境未授权外部数据连接',
        )
    }
    const path = exec.path || []
    check(path.length < 3 && !path.includes(a.id), '协作次数超出限制或存在循环')
    const internal = !!exec.parent
    const message = sample?.question || text(q.text, internal ? 6000 : 5000)
    this.clearExpired()
    const historyScope = threadScope(scope, exec)
    const prior = q.thread ? this.history.get(q.thread) : undefined
    if (q.thread) allow(prior?.scope === historyScope, '会话已失效或配置已变化，请新建会话')
    const thread = q.thread || uid()
    const limit = team.quotas?.find((q) => q.scope === 'member' && q.id === user)?.concurrent || 1
    check(
      internal || (this.active.get(user) || 0) < limit,
      '当前账号已有运行中的任务，请等待完成或先停止',
      429,
    )
    const run: Run = {
      id: uid(),
      agentId: a.id,
      agent: config.name,
      at: Date.now(),
      user,
      by: me.name,
      v: q.mode === 'draft' ? null : q.rev,
      rev: q.rev,
      model: deps.model.name,
      modelId: deps.model.id,
      job: exec.job,
      staffCase: exec.staff?.caseId,
      commissionedBy: exec.staff?.by,
      parent: exec.parent,
      steps: [],
      status: 'running',
      tokens: 0,
      ms: 0,
      skills: mode === 'auto' ? [] : deps.skills.map((s) => s.name + ' v' + s.v),
      mcp: [],
      hash,
      checkId: sample?.id,
      checkStamp: sample ? fingerprint(sample) : undefined,
    }
    run.trace = exec.trace || exec.journal?.progress.trace || run.id
    if (exec.journal) exec.journal.progress.trace = run.trace
    if (exec.remote) {
      run.telemetryId = exec.remote.traceId
      run.parentSpan = exec.remote.parentSpan
    }
    const actor = this.store.identity(exec.staff?.delegated || user, team.id, run.trace, exec.login)
    if (exec.staff) actor.authority = exec.staff.authority
    actor.invocation = { run: run.id, agent: run.agentId, job: exec.job }
    if (exec.staff && !exec.staff.delegated) {
      const employee = required(team.employees?.find((e) => e.id === user))
      actor.employee = { code: employee.code, caseId: exec.staff.caseId }
    }
    const history = exec.history || prior?.messages || []
    const step = (label: string, start: number) => run.steps!.push({ label, ms: Date.now() - start })
    const slots = exec.slots || this.sandbox?.reserve(depth(team, config))
    if (slots && exec.ownership) slots.ownership = exec.ownership
    const purpose = q.mode === 'draft' || nestedTrial ? 'trial' : undefined
    let initialReservation: string | undefined
    try {
      admit(this.store, team, run, deps.model)
      // Reserve before returning a start event. Reviews may postpone a model call.
      if (!planning && !config.links?.length)
        initialReservation = reserveCall(this.store, team, run, deps.model, purpose)
    } catch (e) {
      try {
        if (run.calls === 0) {
          run.status = 'error'
          run.error = e instanceof AppError ? e.message : '运行登记失败'
          await this.store.finishRun(team.id, run)
        }
      } finally {
        if (!internal) slots?.release()
      }
      throw e
    }
    if (!internal) this.active.set(user, (this.active.get(user) || 0) + 1)
    const deadline = AbortSignal.timeout(this.timeout)
    const stop = new AbortController()
    const signal = AbortSignal.any([abort, deadline, stop.signal])
    const recheck = () => {
      signal.throwIfAborted()
      this.store.control?.assertOnline()
      checkSession?.()
      const current = this.resolve(user, q, exec)
      environment(current.team, config.environment, exec.environments || [profile])
      allow(current.scope === scope, '权限发生变化，本次运行已停止')
    }
    // A binding may be revoked by the enterprise service independently of
    // local store revisions. Refresh it while the model or sandbox is busy.
    const platform = this.store.enterprise
    const attached = platform?.service(team.id, user)
    let checking = false
    let nextCheck = 0
    // Check rights even when a slow upstream has not streamed any text yet.
    const guard = setInterval(() => {
      if (platform && attached && !checking && Date.now() >= nextCheck) {
        checking = true
        nextCheck = Date.now() + 2000
        void platform
          .prepare(team.id, user, signal)
          .then(recheck)
          .catch((e) => stop.abort(e))
          .finally(() => {
            checking = false
          })
      }
      try {
        recheck()
      } catch (e) {
        stop.abort(e)
      }
    }, 750)
    guard.unref()
    const origins: Origin[] = [...(exec.origins || [])]
    const program = new Program({
      task: exec.job,
      journal: exec.journal,
      route: exec.parentTask || a.id,
      parent: exec.parentTask,
      origins,
      check: recheck,
      team: () => this.store.space(user, team.id).team,
      onStep: (action) => send({ type: 'step', action }),
    })

    const ctx = {
      store: this.store,
      resolved,
      actor,
      exec,
      run,
      program,
      profile,
      mode,
      planning,
      signal,
      message,
      history,
      origins,
      step,
      recheck,
      send,
    }
    const { gateway, remaining, reserve, releaseBudget } = modelGateway(
      ctx,
      this.queue,
      this.generate,
      purpose,
      initialReservation,
    )
    let workspaceCall: string | undefined
    let isolated: ExecutionLease | undefined
    const recycle = async () => {
      if (!isolated) return true
      const begin = Date.now()
      const lease = isolated
      isolated = undefined
      let ok = false
      try {
        ok = await lease.close()
      } catch {
        // The lease reconciler owns outstanding cleanup. Never resubmit the operation.
        if (run.isolation) run.isolation.state = 'cleanup-pending'
      }
      // A replacement may finish while a previous node still owes a receipt.
      const released = ok && run.isolation?.state !== 'cleanup-pending'
      if (workspaceCall)
        endExternal(this.store, team, run, workspaceCall, { status: released ? 'done' : 'error' })
      workspaceCall = undefined
      step(released ? '回收独立工作区' : '工作区回收待确认', begin)
      return ok
    }
    let terminal: RunEvent | undefined
    try {
      if (this.store.control) {
        await this.store.control.flush()
        recheck()
      }
      if (nestedTrial) step('草稿协作试跑', run.at)
      send({ type: 'start', id: run.id })
      // Fail closed before invoking delegated agents or MCP operations.
      if (this.sandbox) {
        phase('workspace')
        const begin = Date.now()
        workspaceCall = beginExternal(this.store, team, run, { kind: 'workspace', service: profile.id })
        isolated = await this.sandbox.start(
          run,
          signal,
          gateway,
          slots,
          async () => {
            this.store.saveRun(team.id, run)
            if (this.store.control) await this.store.control.flush()
            recheck()
          },
          profile,
        )
        phase('ready')
        step('隔离检查与 ' + harnessNames[profile.engine] + ' 初始化', begin)
        this.store.saveRun(team.id, run)
        if (this.store.control) await this.store.control.flush()
        recheck()
      }
      const refs: ResourceFile[] = []
      const evidence: ResourceFile[] = []
      const trial = q.mode === 'draft' || !!exec.draftTrial || !!exec.staff?.authority?.trial
      const lookup = lookupGate(ctx)
      const loadSources = registerCapabilities({
        beforeWrite: lookup.required ? lookup.verify : undefined,
        phase,
        delegatedTools: exec.delegatedTools,
        store: this.store,
        team,
        actor,
        program,
        profile,
        run,
        deps,
        operation: q.operation,
        mode,
        trial,
        signal,
        message,
        step,
      })
      const controlled = protectDistributedSteps(program, team, deps.skills)

      lookup.beforeDelegation(q.operation)
      const collaborators = config.links?.length
        ? await collaborate(ctx, {
            trial,
            draft: q.mode === 'draft',
            slots,
            children: this.children,
            runChild: this.run.bind(this),
          })
        : []
      const files = exec.files || []
      const fileExcerpts: ResourceFile[] = []
      for (const file of files) {
        const limit = Math.floor(
          (deps.model.provider === 'local' ? 3600 : Math.min(16000, deps.model.context / 2)) / files.length,
        )
        const selected = excerpt(file, limit, message)
        refs.push(selected)
        if (selected !== file) fileExcerpts.push(selected)
      }
      // Once the required collaborators have finished, an approved operation
      // will be followed by a model call. Check its live budget before dispatch.
      const resumingOperation = program.progress.steps.some(
        (s) => s.route === program.ctx.route && s.kind === 'operation' && s.automatic && s.status === 'ready',
      )
      if (q.operation || resumingOperation) {
        if (planning) check(remaining() > 0, '任务已达轮次上限，请重新发起')
        reserve()
      }
      if (deps.bindings.length) await loadSources(refs, evidence)
      if (planning) {
        check(remaining() > 0, '任务已达轮次上限，请重新发起')
        await program.resume()
      }
      recheck()

      lookup.beforeGeneration()
      const answerContext = prepareAnswer(ctx, { collaborators, refs, evidence, fileExcerpts }, remaining)
      let tick = 0
      const startModel = Date.now()
      let first = false
      const output = await (isolated?.generate ?? gateway)(
        {
          model: deps.model,
          system: answerContext.system,
          history,
          endpoint: this.store.registry.get(team.id, deps.model.id),
          text: answerContext.question,
          signal,
          emit: (s) => {
            if (signal.aborted) return
            if (controlled || origins.length || Date.now() - tick > 200) {
              try {
                recheck()
                tick = Date.now()
              } catch (error) {
                stop.abort(error)
                return
              }
            }
            if (s && !first) {
              first = true
              step('首字等待', startModel)
            }
            if (s && !complete && !answerContext.evidencePlan && lookup.ready())
              send({ type: 'text', text: s })
          },
        },
        answerContext.plan,
      )
      recheck()
      step('模型生成', startModel)
      if (isolated) {
        phase('release')
        check(await recycle(), '隔离工作区回收未确认，请管理员检查执行器', 503)
        recheck()
      }
      lookup.verify()
      phase('verify')
      run.status = 'done'
      if (sample) {
        const checkResult = examine(sample, output.text)
        run.passed = checkResult.passed
        run.checkRev = q.checkRev
        run.checkResult = {
          ...checkResult,
          expected: expectation(sample),
          actual: checkResult.passed ? '各项符合' : '请查看差异',
        }
        terminal = {
          type: 'done',
          tokens: run.tokens,
          ms: Date.now() - run.at,
          text: output.text,
          passed: run.passed,
        }
        return
      }
      const dataVerification = verifyAnswer(answerContext.evidencePlan, output.text)
      const answer = dataVerification?.safeAnswer ?? output.text
      const policyVerification = verifyPolicyAnswer(
        this.store,
        team,
        [run.user, actor.user],
        message,
        answer,
        origins,
        deps.bindings.filter((b) => isLibrary(b.service)).map((b) => b.service.id),
      )
      const policySummary: Run['verification'] = policyVerification
        ? {
            at: policyVerification.checkedAt,
            status: policyVerification.status === 'error' ? 'wrong' : policyVerification.status,
            details: policyVerification.findings.map((f) => f.message),
          }
        : undefined
      const verification = verificationSummary(dataVerification, policySummary)
      recordQuality(this.store, team.id, run, message, answer, verification)
      if (exec.job || internal) {
        terminal = {
          type: 'done',
          tokens: run.tokens,
          ms: Date.now() - run.at,
          text: answer,
          dataVerification,
          policyVerification,
          verification,
        }
        return
      }
      const messages: Turn[] = [
        ...(prior?.messages || []),
        { role: 'user', text: message },
        { role: 'assistant', text: answer },
      ]
      while (messages.length > 2 && messages.reduce((t, m) => t + m.text.length, 0) > 5500)
        messages.splice(0, 2)
      if (this.history.size >= 100) this.history.delete(this.history.keys().next().value!)
      const retained = messages.slice(-12)
      this.history.set(thread, {
        scope: historyScope,
        messages: retained,
        time: Date.now(),
        request: { team: team.id, id: a.id, rev: q.rev, mode: q.mode },
        runs: [...(prior?.runs || []), run.id].slice(-retained.length / 2),
      })
      terminal = {
        type: 'done',
        thread,
        tokens: run.tokens,
        ms: Date.now() - run.at,
        text: answer,
        dataVerification,
        policyVerification,
        verification,
      }
    } catch (e) {
      if (stop.signal.aborted) e = stop.signal.reason
      if (e instanceof MissingLookup && isolated && !(await recycle()))
        e = new AppError('工作区回收待确认，请联系管理员', 503)
      if (e instanceof Suspension && !signal.aborted) {
        if (await recycle()) {
          run.status = 'waiting'
          if (internal) throw e
          terminal = { type: 'hold', reason: e.message }
          return
        }
        e = new AppError('工作区回收待确认，请联系管理员', 503)
      }
      run.status = abort.aborted ? 'cancelled' : 'error'
      run.error = abort.aborted
        ? '已停止运行'
        : deadline.aborted
          ? '运行超时'
          : e instanceof AppError
            ? e.message
            : '模型运行失败，请检查服务和可用内存后重试'
      if (!abort.aborted)
        terminal = {
          type: 'error',
          message: run.error,
          ...(internal && !signal.aborted && e instanceof MissingLookup
            ? { reason: 'missing-lookup' as const }
            : {}),
        }
    } finally {
      clearInterval(guard)

      // Accounting failures must not strand a local slot or a member's concurrency quota.
      try {
        try {
          releaseBudget()
        } finally {
          if (isolated) await recycle()
          if (workspaceCall) endExternal(this.store, team, run, workspaceCall, { status: 'error' })
        }
      } finally {
        if (!internal) {
          slots?.release()
          const left = (this.active.get(user) || 1) - 1
          if (left) this.active.set(user, left)
          else this.active.delete(user)
        }
      }
      delete run.reservedCost
      delete run.reservedTokens
      run.ms = Date.now() - run.at
      await this.store.finishRun(team.id, run)
      if (terminal && !abort.aborted) {
        if (terminal.type === 'done') {
          try {
            recheck()
          } catch {
            this.history.delete(thread)
            send({ type: 'error', message: '无法确认当前权限或运行已超时，本次回答未交付' })
            return
          }
        }
        send(terminal)
      }
    }
  }
}
