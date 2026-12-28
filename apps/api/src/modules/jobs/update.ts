import { CancelRemote } from '../../protocols/public.ts'
import { actions, operationResult, proof, unsafeRetry } from '../operations/public.ts'
import { eraseConversation } from '../retention/public.ts'
import { jobSourcesCurrent } from '../library-access/public.ts'
import { canResumeOperation } from '@mira/domain/business'
import { reviewCommand } from './approval-commands.ts'
import { type Action } from '@mira/domain/types'
import { pendingJob } from '@mira/domain/web'
import { allow, check, number, required, text } from '../../domain/core.ts'
import { type JobRepository } from './repository.ts'
import { cancellationNotice, type JobActivity } from './activity.ts'

export function update(repo: JobRepository, activity: JobActivity, user: string, x: Action, login?: string) {
  return repo.store.atomic(() => {
    const { team, me } = repo.store.space(user, x.team)
    if (['rename', 'pin', 'delete'].includes(x.op)) {
      const s = repo.session(x.session)
      allow(s.value.team === team.id && s.value.owner === user)
      if (x.op === 'delete') {
        check(!repo.items(x.session).some((j) => pendingJob(j.status)), '请先取消未完成的任务')
        eraseConversation(repo.store, team.id, user, x.session)
        return
      }
      allow(repo.canRead(team, me, s.value))
      if (x.op === 'rename') s.value.title = text(x.title, 64)
      if (x.op === 'pin') s.value.pinned = !s.value.pinned
      repo.setSession(s.value, s.scope)
      return
    }
    const item = repo.record(x.id)
    allow(item.team === team.id)
    const now = Date.now()
    if (['approve', 'reject'].includes(x.op)) {
      const decision = reviewCommand(repo, team, me, item, x)
      if (decision.replay) return decision.replay
      const waiting = item.progress?.steps.find((s) => s.status === 'review')
      if (waiting) {
        allow(user !== item.owner && user !== item.assignment?.by, '该操作需要另一位发布人或管理员审批')
        allow(jobSourcesCurrent(team, item, user), '无权审核本次操作的依据')
        check(
          x.proof === waiting.proof && waiting.proof === proof(item.id, waiting),
          '审批内容已变更，请刷新后重试',
          409,
        )
      }
      if (item.operation && !waiting) {
        allow(user !== item.owner && user !== item.assignment?.by, '该操作需要另一位发布人或管理员审批')
        const inspection = repo.inspect(user, x)
        check(x.proof && x.proof === inspection.proof, '请重新查看并确认本次操作参数', 409)
        if (x.op === 'approve') item.approvalSeal = { by: me.id, at: now, proof: inspection.proof! }
      }
      if (x.op === 'approve') {
        const r = repo.savedScope(item)
        if (waiting) {
          waiting.status = 'ready'
          waiting.approvedBy = me.id
          waiting.approvedAt = waiting.updated = now
          // A review raised by an executing step holds its old run. Retry and
          // re-login have already allocated a new attempt and cleared runId.
          if (item.runId) item.attempt++
          item.runId = undefined
        }
        if (item.assignment || r.needsApproval || team.requireReview)
          allow(user !== item.owner && user !== item.assignment?.by, '该操作需要另一位发布人或管理员审批')
        item.status = item.due > now ? 'scheduled' : 'queued'
        item.approvedBy = me.id
      } else {
        if (waiting) {
          waiting.status = 'declined'
          waiting.updated = now
          activity.stopChildren(item)
        }
        item.status = 'rejected'
        item.error = text(x.reason, 240)
      }
      const receipt = decision.commit?.()
      repo.save(item, me.name + (x.op === 'approve' ? ' 已批准运行' : ' 已驳回'))
      repo.store.audit(team.id, {
        at: now,
        by: me.name,
        action: x.op === 'approve' ? '批准执行' : '驳回执行',
        target: item.name,
        detail: waiting
          ? [item.id, waiting.id, waiting.proof].join(' · ')
          : item.operation
            ? [item.id, x.proof].join(' · ')
            : item.id,
      })
      return receipt
    }
    if (item.assignment) {
      allow(['pause', 'resume', 'retry', 'cancelChild', 'verifyCancel'].includes(x.op))
      const { c } = repo.staff.read(team, me, { op: 'read', staff: item.owner, id: item.assignment.caseId })
      if (c.status === 'failed' && ['retry', 'resume'].includes(x.op)) {
        allow(
          c.job === item.id &&
            !c.child &&
            ['error', 'paused'].includes(item.status) &&
            item.assignment.by === me.id,
          '请由原交办人核对当前事项后续办',
        )
        // savedScope revalidates the original assignment below. The whole
        // transaction rolls back if the job can no longer be resumed.
        c.status = 'working'
        repo.staff.log(c, me.name, '从原任务续办，保留已完成步骤')
      }
      allow(
        ((c.status === 'working' && c.job === item.id) || x.op === 'verifyCancel') &&
          jobSourcesCurrent(team, item, me.id),
        '此事项已不可办理',
      )
    } else {
      allow(item.owner === user)
      allow(repo.canRead(team, me, repo.session(item.session).value), '此任务已不可访问')
    }
    if (x.op === 'closeWithReceipt') {
      // Local confirmation only. Never enqueue a run, re-exchange a token or
      // let an unconfirmed external outcome turn into a completed job.
      repo.read(user, team.id, item.id)
      allow(repo.activeLogin(item, login), '请使用原账号重新登录后核对回执')
      const result = operationResult(repo.store, team, user, item)
      allow(result && result.id === x.operationId, '无法核对该操作回执，请刷新检查权限')
      if (
        item.status === 'done' &&
        item.receiptClosedAtRevision &&
        item.receiptClosedAtRevision === x.expectedRevision
      )
        return
      check(
        result.canClose && x.expectedRevision === item.updated && !activity.active.has(item.id),
        '任务或回执已变化，请刷新后核对',
        409,
      )
      item.receiptClosedAtRevision = item.updated
      item.status = 'done'
      item.error = undefined
      item.answer = '已按业务回执办结。未重新提交业务操作，未生成新的模型回答。'
      delete item.verification
      delete item.dataVerification
      delete item.policyVerification
      repo.save(item, '经办人核对后按业务回执办结')
      repo.store.audit(team.id, {
        at: now,
        by: me.name,
        action: '按业务回执办结',
        target: item.name,
        detail: [item.id, result.id].join(' · '),
      })
      return
    }
    if (x.op === 'verifyCancel') {
      repo.viewJob(user, x)
      const target = required(
        item.progress?.steps.find((s) => s.kind === 'agent' && s.id === x.task && s.status === 'pending'),
      )
      check(!activity.active.has(item.id) && target.remoteId, '正在回收或没有远端编号，请稍后核对')
      if (item.requiresLogin) {
        allow(!item.assignment || item.assignment.by === user, '请由原委托人重新授权')
        allow(repo.activeLogin(item, login), '请使用原任务身份重新登录后核对')
        if (login) repo.logins.set(item.id, login)
      }
      activity.stopChildren(item, target.id)
      repo.save(item, '重新核对远端取消状态')
      return
    }
    if (x.op === 'cancelChild') {
      const child = required(item.progress?.steps.find((s) => s.id === x.task && s.kind === 'agent'))
      if (item.status === 'paused') {
        check(
          !activity.active.has(item.id) && ['running', 'input'].includes(child.status),
          '正在回收或已结束，请刷新状态',
        )
        activity.stopChildren(item, child.automatic ? child.id : undefined)
        if (!child.automatic) {
          item.status = 'error'
          item.error = '必经协作已中止，未继续执行后续步骤'
        } else {
          item.pauseReason = 'manual'
          item.error = '已停止这项协作，确认取消后可继续办理'
        }
        repo.save(item, item.error)
      } else {
        check(item.status === 'running' && child.status === 'running', '子任务已结束或正在暂停')
        repo.runtime.cancelChild(child.id)
      }
      repo.store.audit(team.id, {
        at: now,
        by: me.name,
        action: '取消子任务',
        target: item.name,
        detail: child.id,
      })
      return
    }
    if (x.op === 'pause') {
      check(
        item.status === 'running' && !item.operation && !unsafeRetry(item.progress),
        '当前不便暂停，请等待操作回执',
      )
      check(
        !item.progress?.steps.some((s) => s.kind === 'agent' && s.status === 'running' && s.remoteId),
        '外部协作中，请等待结果或取消',
      )
      item.status = 'paused'
      item.pauseReason = 'manual'
      item.error = '已暂停，继续时将重新核对权限和已完成步骤'
      activity.active.get(item.id)?.abort()
      repo.save(item, me.name + ' 已暂停')
      return
    }
    if (x.op === 'cancel') {
      check(pendingJob(item.status) || item.status === 'paused', '任务已结束')
      activity.stopChildren(item)
      item.status = 'cancelled'
      item.error = cancellationNotice(item)
      activity.active.get(item.id)?.abort(new CancelRemote())
      repo.save(item, item.error)
      return
    }
    if (x.op === 'reschedule') {
      check(
        ['approval', 'scheduled', 'queued'].includes(item.status) && !item.progress?.steps.length,
        '任务已开始',
      )
      repo.savedScope(item)
      item.due = number(x.due, now + 365 * 86400000, now)
      item.approvedBy = undefined
      item.approvalSeal = undefined
      item.status = item.needsApproval ? 'approval' : 'scheduled'
      repo.save(item, item.needsApproval ? '已修改执行时间，等待重新审批' : '已更改执行时间')
      return
    }
    check(
      ['retry', 'resume'].includes(x.op) &&
        ['error', 'cancelled', 'paused', 'rejected'].includes(item.status),
      '当前状态不可重试',
    )
    check(!activity.active.has(item.id), '原请求尚未完全停止，请稍后再试')
    check(
      !item.operation ||
        canResumeOperation({ actions: actions(item.progress), pauseReason: item.pauseReason }),
      '为防止重复操作，请核对原执行结果后重新发起并确认',
    )
    if (item.requiresLogin) {
      allow(!item.assignment || item.assignment.by === user, '请由原委托人重新授权')
      allow(repo.activeLogin(item, login), '请使用原任务身份重新登录后继续')
    }
    check(repo.items(item.session).at(-1)?.id === item.id, '已有新消息，请在对话末尾再次提问')
    repo.checkPendingLimit(item.owner)
    repo.savedScope(item)
    check(!unsafeRetry(item.progress), '该操作需人工核对，不能自动重试。请核对后重新发起')
    const pending = item.progress?.steps.find((s) => s.status === 'input')
    if (pending?.kind === 'input' || x.feedback) {
      const feedback = text(x.feedback, 1600)
      const progress = (item.progress ??= { steps: [] })
      ;(progress.feedback ??= []).push(feedback)
    }
    if (pending) {
      pending.status = 'ready'
      pending.updated = now
    }
    const reviewAgain = item.progress?.steps.find(
      (s) =>
        s.automatic &&
        s.proof &&
        ((s.kind === 'operation' && s.status === 'error' && s.outcome === 'unavailable') ||
          (item.pauseReason === 'login' && s.status === 'ready' && !s.remoteId)),
    )
    if (reviewAgain) {
      reviewAgain.status = 'review'
      reviewAgain.detail =
        reviewAgain.outcome === 'unavailable'
          ? '上次未送达，待重新审批后按原操作编号办理'
          : '原登录授权已失效，请重新核对本次申请'
      reviewAgain.approvedBy = undefined
      reviewAgain.approvedAt = undefined
      reviewAgain.updated = now
    }
    const continuing = item.status === 'paused' && !!item.pauseReason && item.pauseReason !== 'login'
    item.status =
      item.needsApproval && (!continuing || !item.approvedBy || reviewAgain) ? 'approval' : 'queued'
    if (login && (!item.assignment || item.assignment.lane === 'personal')) repo.logins.set(item.id, login)
    item.attempt++
    if (item.status === 'approval') {
      item.approvedBy = undefined
      item.approvalSeal = undefined
      item.assignedReviewer = undefined
      item.deadline = undefined
    }
    item.answer = ''
    delete item.verification
    delete item.policyVerification
    delete item.dataVerification
    item.error = undefined
    item.ms = undefined
    item.tokens = undefined
    item.runId = undefined
    item.sources = []
    item.skills = []
    item.evidence = undefined
    item.collaborators = undefined
    item.due = now
    repo.save(item, '第 ' + item.attempt + ' 次提交')
    return undefined
  })
}
