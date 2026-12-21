import { activityLabel } from '@mira/domain/execution'
import { type Ownership } from './job-ownership.ts'
import { jobSourcesCurrent, mergeOrigins } from '../knowledge/public.ts'
import type { Turn } from '@mira/contracts/sessions'
import type { WorkItem } from '@mira/domain/web'
import type { ResourceFile } from '@mira/contracts/files'
import { allow, check, AppError, required } from '@mira/runner/guards'
import { request, type JobRepository } from './repository.ts'
import { cancellationNotice, type JobActivity } from './activity.ts'

export async function execute(
  repo: JobRepository,
  activity: JobActivity,
  item: WorkItem,
  ctl: AbortController,
  lease: Ownership,
) {
  try {
    const resolved = repo.savedScope(item)
    if (!repo.activeLogin(item)) {
      item.status = 'paused'
      item.pauseReason = 'login'
      item.error = '原登录授权已失效，请由原发起人重新登录并确认续办'
      repo.save(item, item.error)
      return
    }
    repo.authorized(item, resolved.team, resolved.needsApproval)
    const history: Turn[] = []
    const staff = item.assignment ? repo.staff.context(item) : undefined
    item.origins = mergeOrigins(item.origins, staff?.origins)
    for (const prev of repo
      .items(item.session)
      .filter((j) => j.status === 'done')
      .slice(-6)) {
      if (!jobSourcesCurrent(resolved.team, prev)) continue
      item.origins = mergeOrigins(item.origins, prev.origins)
      history.push({ role: 'user', text: prev.text }, { role: 'assistant', text: prev.answer })
    }
    while (history.length && history.reduce((n, t) => n + t.text.length, 0) > 5500) history.splice(0, 2)
    item.status = 'running'
    item.runningSince = Date.now()
    delete item.activity
    item.pauseReason = undefined
    repo.save(item, '开始运行')
    const progress = (item.progress ??= { steps: [] })
    let hold = '',
      flush = 0,
      completed = false
    await repo.runtime.run(
      item.owner,
      request(item),
      ctl.signal,
      (e) => {
        if (ctl.signal.aborted || !lease.matches()) return
        if (e.type === 'start') {
          item.runId = String(e.id)
          repo.save(item, '已创建运行记录', item.runId)
        }
        if (e.type === 'phase') {
          const { type, ...activity } = e
          const changed = !item.activity || activityLabel(item.activity) !== activityLabel(activity)
          item.activity = activity
          repo.save(item, changed ? activityLabel(activity) : undefined)
        }
        if (e.type === 'queued') {
          delete item.activity
        }
        if (e.type === 'queued') repo.save(item, '等待本机模型，前面还有 ' + String(e.ahead) + ' 个请求')
        if (e.type === 'delegate') {
          item.activity = { phase: 'delegate', at: Date.now() }
          repo.save(item, '委派给 ' + String(e.name), String(e.id))
        }
        if (e.type === 'context') {
          item.sources = e.sources as string[]
          item.origins = mergeOrigins(item.origins, e.origins as WorkItem['origins'])
          item.evidence = e.evidence as ResourceFile[]
          item.collaborators = e.collaborators as ResourceFile[]
          item.skills = e.skills as string[]
          if (resolved.config.delivery !== 'complete') repo.save(item, '已加载本轮上下文')
        }
        if (e.type === 'text' && resolved.config.delivery !== 'complete') {
          item.answer += String(e.text)
          if (Date.now() - flush > 180) {
            repo.save(item)
            flush = Date.now()
          }
        }
        if (e.type === 'hold') hold = String(e.reason)
        if (e.type === 'error') item.error = String(e.message)
        if (e.type === 'done') {
          item.answer = String(e.text)
          item.dataVerification = e.dataVerification as WorkItem['dataVerification']
          item.policyVerification = e.policyVerification as WorkItem['policyVerification']
          item.verification = e.verification as WorkItem['verification']
          item.ms = Number(e.ms)
          item.tokens = Number(e.tokens)
          completed = true
        }
      },
      () => {
        lease.verify()
        repo.checkPeer(item)
        allow(repo.activeLogin(item), '原登录授权已失效，本次任务已停止')
        allow(
          jobSourcesCurrent(repo.store.space(item.owner, item.team).team, item),
          '任务关联资料的访问权限已发生变化',
        )
        if (item.assignment) repo.staff.context(item)
        if (item.needsApproval)
          repo.authorized(item, repo.store.space(item.owner, item.team).team, resolved.needsApproval)
      },
      {
        staff,
        ownership: lease,
        origins: item.origins,
        environments: item.environments,
        journal: {
          progress,
          save: async (label, origins) => {
            if (ctl.signal.aborted) {
              const saved = repo.record(item.id)
              if (saved.attempt === item.attempt && ['cancelled', 'paused'].includes(saved.status)) {
                // Never overwrite a concurrent stop. Only merge final receipts.
                for (const s of saved.progress?.steps || []) {
                  const receipt = progress.steps.find((p) => p.id === s.id)
                  if (
                    receipt &&
                    ['pending', 'cancelled', 'uncertain', 'done'].includes(receipt.status) &&
                    ['running', 'pending', 'cancelled', 'uncertain'].includes(s.status)
                  ) {
                    Object.assign(s, receipt)
                  }
                }
                saved.origins = mergeOrigins(saved.origins, origins)
                if (saved.status === 'cancelled') saved.error = cancellationNotice(saved)
                repo.save(saved)
              }
              return
            }
            lease.verify()
            item.origins = mergeOrigins(item.origins, origins)
            repo.save(item, label)
            if (repo.store.control) await repo.store.control.flush()
          },
        },
        login: repo.logins.get(item.id),
        remote: repo.peers.get(item.id)?.context,
        history,
        files: item.files,
        job: item.id,
        approval: !!item.approvedBy,
      },
    )
    ctl.signal.throwIfAborted()
    lease.verify()
    if (hold) {
      repo.savedScope(item)
      const waiting = required(
        progress.steps.find((s) => s.status === (hold === 'review' ? 'review' : 'input')),
      )
      if (hold === 'review') {
        item.status = 'approval'
        item.needsApproval = true
        item.requiredApproval = true
        item.approvedBy = undefined
        item.assignedReviewer = undefined
        item.deadline = undefined
        item.reason =
          waiting.kind === 'review'
            ? '请根据协作意见决定是否继续办理。'
            : '请核对目标和具体参数，批准后只执行本次申请'
        repo.store.audit(item.team, {
          at: Date.now(),
          by: item.by,
          action: '请求操作审批',
          target: item.name,
          detail: waiting.id,
        })
      } else {
        item.status = 'paused'
        item.pauseReason = 'input'
        item.error = waiting.detail || '请补充信息'
      }
      repo.save(item, hold === 'review' ? '工作区已释放，等待操作审批' : '工作区已释放，等待补充')
      return
    }
    check(completed, item.error || '任务没有完成')
    if (item.assignment) repo.staff.context(item)
    item.status = 'done'
    repo.save(item, '已完成')
  } catch (error) {
    if (!lease.matches()) return
    if (ctl.signal.aborted) {
      if (activity.closing && repo.record(item.id).status === 'running') {
        item.status = 'paused'
        item.error = '服务停止，任务已暂停'
        repo.save(item, item.error)
      }
      return
    }
    item.status = 'error'
    item.error = error instanceof AppError ? error.message : '任务运行失败，请稍后重试'
    repo.save(item, '未完成 · ' + item.error)
  }
}
