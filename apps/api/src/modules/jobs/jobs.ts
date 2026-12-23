import { trimJobEvents } from './job-events.ts'
import { childSnapshot, CancelRemote } from '../../protocols/public.ts'
import { setOperationOutcome } from '../operations/public.ts'
import { tickTerminal } from './terminal-notices.ts'
import { claimJob, keepOwnership } from './job-ownership.ts'
import { drainRecovery, recoveryTick } from '../recovery/public.ts'
import { tickNotify, tickInbox } from '../inbox/public.ts'
import { tickIncident } from '../governance/public.ts'
import { tickRetention } from '../retention/public.ts'
import { tickQuality } from '../quality/public.ts'
import { nextStep } from '@mira/domain/business'
import type { OperationState } from '@mira/contracts/operations'
import { assignReviewer } from './approvals.ts'
import { Staff } from '../staff/public.ts'
import { type Action } from '@mira/domain/types'
import type { WorkItem } from '@mira/domain/web'
import type { ResourceFile } from '@mira/contracts/files'
import { AppError, required } from '@mira/runner/guards'
import type { Runtime } from '../runtime/public.ts'
import type { JobDispatcher } from '../../infrastructure/queue/dispatch.ts'
import type { Store } from '../../infrastructure/storage/store.ts'
import { JobRepository, parse, request, type Grant } from './repository.ts'
import { JobActivity, cancellationNotice } from './activity.ts'
import { list as listJobs, agentTasks } from './queries.ts'
import { originalAttachment, exportContent } from './exports.ts'
import { enqueue } from './enqueue.ts'
import { update } from './update.ts'
import { execute } from './execute.ts'

export class Jobs {
  store: Store
  runtime: Runtime
  staff: Staff
  private readonly repo: JobRepository
  private readonly activity: JobActivity
  private clock?: ReturnType<typeof setInterval>
  private seenRevision = -1
  private reviewTick = 0
  private deliveryTick = 0
  private dispatcher?: JobDispatcher
  private drained?: Promise<void>
  constructor(runtime: Runtime, dispatcher?: JobDispatcher) {
    this.dispatcher = dispatcher
    this.runtime = runtime
    this.store = runtime.store
    this.staff = new Staff(runtime, {
      enqueue: (user, x, assignment, login) =>
        this.repo.record(enqueue(this.repo, user, x, undefined, login, undefined, assignment).id),
      cancel: (j) => {
        this.activity.stopChildren(j)
        this.activity.active.get(j.id)?.abort(new CancelRemote())
        j.status = 'cancelled'
        j.error = cancellationNotice(j)
        this.repo.save(j, j.error)
      },
    })

    this.repo = new JobRepository(runtime, this.staff)
    this.activity = new JobActivity(this.repo)
  }
  read(user: string, teamId: string, id: string) {
    return this.repo.read(user, teamId, id)
  }
  inspect(user: string, x: Action) {
    return this.repo.inspect(user, x)
  }
  list(user: string, x: Action) {
    return listJobs(this.repo, user, x)
  }
  agentTasks(user: string, teamId: string, agent: string) {
    return agentTasks(this.repo, user, teamId, agent)
  }
  originalAttachment(user: string, x: Action) {
    return originalAttachment(this.repo, user, x)
  }
  exportContent(user: string, x: Action, audit = true) {
    return exportContent(this.repo, user, x, audit)
  }
  update(user: string, x: Action, login?: string) {
    return update(this.repo, this.activity, user, x, login)
  }
  task(user: string, x: Action) {
    const j = this.repo.viewJob(user, x)
    return childSnapshot(
      j,
      required(
        j.progress?.steps.find((s) => s.id === x.task),
        '子任务不存在',
      ),
    )
  }
  artifact(user: string, x: Action): ResourceFile {
    return this.exportContent(user, { ...x, kind: 'artifact' }) as ResourceFile
  }
  start(user: string, x: Action, messageId?: string, login?: string, peer?: Grant) {
    return this.store.atomic(() => enqueue(this.repo, user, x, messageId, login, peer))
  }
  startWorker() {
    if (this.clock) return
    this.activity.closing = false
    // The single-writer instance lock is held before this startup sweep.
    // No automatic replay of an in-flight request after an unclean stop.
    this.store.atomic(() => {
      this.store.db.exec('UPDATE jobLeases SET until=0 WHERE until<>0')
      for (const row of this.store.db.prepare("SELECT body FROM jobs WHERE status='running'").all()) {
        const item = parse<WorkItem>(row)
        item.status = 'paused'
        for (const s of item.progress?.steps || []) {
          if (s.kind === 'agent' && s.status === 'running' && s.remoteId) {
            s.status = 'input'
            s.detail = '已保留远端任务编号，继续时只查询原任务。'
            s.updated = Date.now()
            continue
          }
          if (s.kind !== 'operation' || s.status !== 'running') continue
          const ledger = this.store.db
            .prepare(
              "SELECT json_extract(body,'$.state') AS state FROM operations WHERE team=? AND id=? AND job=?",
            )
            .get(item.team, s.id, item.id)
          const state = ledger?.state as OperationState | undefined
          setOperationOutcome(s, !state || state === 'sending' ? 'unknown' : state)
          s.updated = Date.now()
        }
        item.error =
          '服务重启，任务已暂停。' +
          (nextStep({ status: item.status, actions: item.progress?.steps }) ||
            (item.operation ? '请核对业务回执和已完成步骤。' : '请确认后从已保存的进度继续。'))
        this.repo.save(item, item.error)
      }
    })
    this.dispatcher?.start(async (id, attempt) => {
      if (this.activity.closing || (this.store.control && !this.store.control.info().online)) return
      const row = this.store.db
        .prepare("SELECT body FROM jobs WHERE id=? AND status IN ('scheduled','queued') AND due<=?")
        .get(id, Date.now())
      if (!row) return
      const item = parse<WorkItem>(row)
      if (item.attempt === attempt) await this.take(item)
    })
    this.clock = setInterval(() => {
      try {
        this.pump()
      } catch {
        console.error('任务队列检查失败，请检查数据库和磁盘空间')
      }
    }, 500)
    this.clock.unref()
    this.pump()
  }
  close() {
    return (this.drained ??= this.drain())
  }
  private async drain() {
    this.activity.closing = true
    clearInterval(this.clock)
    this.clock = undefined
    for (const ctl of this.activity.active.values()) ctl.abort()
    await Promise.allSettled(this.activity.inFlight)
    await drainRecovery(this.store)
    await this.dispatcher?.close()
  }
  // Do not leave revoked or stale future tasks waiting for approval indefinitely.
  private invalidate() {
    const due = this.store.enterprise && !this.pendingReview && Date.now() >= this.nextEnterpriseCheck
    if ((this.store.revision === this.seenRevision && !due) || this.pendingReview) {
      for (const [id, grant] of this.repo.peers) {
        try {
          grant.valid()
        } catch {
          const item = this.repo.record(id)
          if (item.status !== 'running') {
            item.status = 'error'
            item.error = '协作授权已失效，请由调用方重新提交'
            this.repo.save(item, item.error)
            if (this.store.control) void this.store.control.flush().catch(() => {})
          }
        }
      }
      return
    }
    this.nextEnterpriseCheck = Date.now() + 15000
    const tasks = this.store.db
      .prepare("SELECT body FROM jobs WHERE status IN ('scheduled','approval','queued')")
      .all()
    if (!this.store.enterprise) for (const row of tasks) this.revalidate(parse<WorkItem>(row))
    this.seenRevision = this.store.revision
    if (this.store.enterprise && tasks.length && !this.pendingReview) {
      const scan = this.reviewPending(tasks.map((row) => parse<WorkItem>(row)))
        .catch(() => {
          this.seenRevision = -1
        })
        .finally(() => {
          this.activity.inFlight.delete(scan)
          this.pendingReview = false
        })
      this.pendingReview = true
      this.activity.inFlight.add(scan)
    }
  }
  private revalidate(j: WorkItem) {
    try {
      const r = this.repo.savedScope(j)
      if (j.status !== 'approval') this.repo.authorized(j, r.team, r.needsApproval)
      else if (assignReviewer(r.team, j)) this.repo.save(j, j.error || '已重新分配审批人')
    } catch (e) {
      if (!(e instanceof AppError)) throw e
      j.status = 'error'
      j.error = j.progress?.steps.length
        ? '权限、版本或服务已变更，后续步骤已停止。请核对已完成的操作后重新发起。'
        : '权限、版本或服务已变更，任务未执行。请重新确认后发起。'
      this.repo.save(j, j.error)
    }
  }

  private pendingReview = false
  private nextEnterpriseCheck = 0
  private async reviewPending(tasks: WorkItem[]) {
    const enterprise = this.store.enterprise!
    const groups = new Map<string, WorkItem[]>()
    for (const item of tasks) {
      const key = item.team + '/' + item.owner
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(item)
    }
    // Re-check the author's own authority independently of the HTTP handler
    // that queued the task. Never overwrite an approval or claim after an await.
    for (const items of groups.values()) {
      if (this.activity.closing) return
      await enterprise.library.within(async () => {
        const { team, owner } = items[0]
        if (!(await enterprise.prepare(team, owner, AbortSignal.timeout(3500)))) return
        if (this.activity.closing) return
        for (const item of items) {
          if (this.activity.active.has(item.id)) continue
          const row = this.store.db
            .prepare('SELECT body FROM jobs WHERE id=? AND status=? AND updated=?')
            .get(item.id, item.status, item.updated)
          if (row && row.body === JSON.stringify(item)) this.revalidate(item)
        }
      })
    }
  }
  async prepareReview(user: string, x: Action, signal: AbortSignal) {
    const platform = this.store.enterprise
    if (!platform || typeof x.team !== 'string') return
    const { team, me } = this.store.space(user, x.team)
    if (!platform.service(team.id, user)) return
    // Only load owners of reviews assigned to this account. The caller
    // cannot select another identity or use its credential for retrieval.
    const rows = this.store.db
      .prepare(
        `SELECT DISTINCT user FROM jobs WHERE team=? AND
      json_extract(body,'$.assignedReviewer')=? AND user<>? AND
      ((?='list' AND status='approval') OR id=?)`,
      )
      .all(team.id, me.id, user, x.op, typeof x.id === 'string' ? x.id : '')
    for (const row of rows) {
      signal.throwIfAborted()
      await platform.prepare(team.id, String(row.user), signal)
    }
  }
  pump() {
    if (this.activity.closing || (this.store.control && !this.store.control.info().online)) return
    if (Date.now() >= this.deliveryTick) {
      this.deliveryTick = Date.now() + 5000
      const pending = tickTerminal(this.store, this.read.bind(this))
        .catch(() => {
          console.error('任务结束通知暂停，请核对存储和渠道')
        })
        .finally(() => this.activity.inFlight.delete(pending))
      this.activity.inFlight.add(pending)
    }
    if (Date.now() >= this.reviewTick) {
      this.reviewTick = Date.now() + 30000
      this.store.reviewDeadlines()
      try {
        tickIncident(this.store)
      } catch {
        console.error('异常处置扫描暂停，请检查日志存储')
      }
      tickInbox(this.store)
      const reminders = tickNotify(this.store)
        .catch(() => {
          console.error('企业提醒发送暂停，请核对通道')
        })
        .finally(() => this.activity.inFlight.delete(reminders))
      this.activity.inFlight.add(reminders)
      tickRetention(this.store)
      trimJobEvents(this.store.db)
      const backup = recoveryTick(this.store)
        .catch(() => {
          console.error('自动备份未完成，请检查恢复中心')
        })
        .finally(() => this.activity.inFlight.delete(backup))
      this.activity.inFlight.add(backup)
      this.seenRevision = -1
      const checks = tickQuality(this.store, this.runtime.generate)
        .then(
          () => {},
          () => console.error('定期复核未完成，请检查评审配置'),
        )
        .finally(() => this.activity.inFlight.delete(checks))
      this.activity.inFlight.add(checks)
    }
    const changed = this.store.revision !== this.seenRevision
    const staffChanged = this.staff.tick()
    this.invalidate()
    if ((changed || staffChanged) && this.store.control) void this.store.control.flush().catch(() => {})
    const rows = this.store.db
      .prepare(
        "SELECT body FROM jobs WHERE status IN ('scheduled','queued') AND due<=? ORDER BY due,rowid LIMIT 80",
      )
      .all(Date.now())
    for (const row of rows) {
      if (this.activity.active.size >= 10) break
      const item = parse<WorkItem>(row)
      if (this.dispatcher) {
        if (!this.runtime.busy(item.owner, item.team)) this.dispatcher.offer(item.id, item.attempt)
      } else this.take(item)
    }
  }
  private take(item: WorkItem) {
    if (
      this.activity.closing ||
      this.activity.active.size >= 10 ||
      this.activity.active.has(item.id) ||
      !this.runtime.canStart(item.owner, request(item))
    )
      return
    const lease = claimJob(this.store, item)
    if (!lease) return
    const ctl = new AbortController()
    const release = keepOwnership(this.store, lease, () => ctl.abort())
    this.activity.active.set(item.id, ctl)
    const run = () => execute(this.repo, this.activity, item, ctl, lease)
    const platform = this.store.enterprise
    const work = platform
      ? platform.library.within(async () => {
          await platform.prepare(item.team, item.owner, ctl.signal)
          if (ctl.signal.aborted || !lease.matches()) return
          const row = this.store.db.prepare('SELECT updated,status FROM jobs WHERE id=?').get(item.id)
          if (!row || row.updated !== item.updated || row.status !== item.status) return
          return run()
        })
      : run()
    const task = work
      .finally(async () => {
        release()
        if (!this.activity.closing) {
          const current = this.store.db
            .prepare(
              "SELECT j.body FROM jobs j JOIN jobLeases l ON j.id=l.job WHERE j.id=? AND l.owner=? AND j.status='running' AND l.until=0",
            )
            .get(item.id, lease.owner)
          if (current) {
            const saved = parse<WorkItem>(current)
            saved.status = 'paused'
            saved.error = '执行权已失效，任务暂停。请核对业务回执后续办。'
            this.repo.save(saved, saved.error)
          }
        }
        if (this.store.control) await this.store.control.flush()
      })
      .catch(() => {
        console.error('任务状态写入失败，请检查数据库与磁盘空间')
      })
      .finally(() => {
        this.activity.active.delete(item.id)
        this.activity.inFlight.delete(task)
      })
    this.activity.inFlight.add(task)
    return task
  }
}
