import { verificationQueries } from './repository.generated.ts'
import type { Action } from '@mira/domain/types'
import { verificationSummary } from '@mira/domain/verification'
import { assertActive, checkTool } from '../operation-policy/public.ts'
import { allow, check, text } from '@mira/runner/guards'
import { jobSourcesCurrent } from '../library-access/public.ts'
import { context, jobOf, ownAnswer, recordQuality } from '../quality/public.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import { verifyAnswer } from './verification-answer.ts'
import { prepareVerification } from './verification-plan.ts'

// The job is both the snapshot and the checkpoint. Deleting the conversation
// removes both. No new model request, operation, log payload or external lookup.
export function verificationApi(store: Workspace, user: string, x: Action) {
  check(x.op === 'continue' || x.op === 'correct', '未知的数据核验操作')
  check(
    Object.keys(x).every((k) => ['op', 'team', 'id', 'runId', 'at'].includes(k)),
    '仅可使用原回答和已获准的资料',
  )
  return store.atomic(() => {
    const ctx = context(store, user, text(x.team))
    const run = ownAnswer(ctx, text(x.runId))
    const item = jobOf(store, ctx.team.id, run)
    allow(
      item &&
        item.owner === user &&
        item.id === x.id &&
        item.via === 'web' &&
        !item.assignment &&
        !run.staffCase &&
        !run.commissionedBy &&
        jobSourcesCurrent(ctx.team, item, user),
      '当前无法核对这条回答，请刷新会话',
    )
    const prior = item.dataVerification
    check(prior && prior.at === x.at, '核验已更新，请刷新后查看最新进度', 409)
    const resume = x.op === 'continue'
    check(
      resume ? prior.canContinue : prior.canCorrect && !item.policyVerification,
      resume ? '没有可继续检查的行' : '原始资料不足或涉及制度复核，不能自动更正',
      409,
    )
    const steps = item.progress?.steps.filter((s) => s.route === item.agent)
    for (const step of steps || []) {
      if (step.kind !== 'operation' && step.kind !== 'resource') continue
      const service = ctx.team.services.find((s) => s.id === step.service)
      allow(
        service?.enabled && step.tool && service.allowed.includes(step.tool),
        '原始记录已不可访问，请重新核对授权',
      )
      assertActive(ctx.team, item.agent, user, service, step.tool)
      if (step.kind === 'operation')
        checkTool(ctx.team, item.agent, user, { service: service.id, cap: step.tool, args: step.args })
    }
    const plan = prepareVerification(item.text, item.files, steps, {
      dataAt: prior.dataAt,
      previous: resume ? prior : undefined,
      maxBatches: resume ? undefined : Number.POSITIVE_INFINITY,
    })
    check(plan && plan.snapshot === prior.snapshot, '原始资料已变化，请重新发起核对', 409)
    // A previous scope notice describes a past checkpoint, not an assertion
    // about the newly finished rows. Replace it with the new computed result.
    const build =
      !resume || (!!prior.safeAnswer && item.answer === prior.safeAnswer && !item.policyVerification)
    const candidate = build ? plan.summary : item.answer
    const result = verifyAnswer(plan, candidate)
    check(result && (resume || result.status === 'verified'), '还有无法确定的字段，请补充原始记录', 409)
    result.at = Math.max(prior.at + 1, result.at)
    if (!item.policyVerification) {
      if (build && result.status === 'verified') result.corrected = true
      item.answer = result.safeAnswer ?? candidate
    }
    const policy = item.policyVerification
    item.verification = verificationSummary(
      result,
      policy
        ? {
            at: policy.checkedAt,
            status: policy.status === 'error' ? 'wrong' : policy.status,
            details: [],
          }
        : undefined,
    )
    item.dataVerification = result
    const revision = item.updated
    item.updated = Math.max(Date.now(), revision + 1)
    item.history.push({
      at: item.updated,
      text: resume ? '已继续核对原始数据' : '已按原始记录更正并复核',
      runId: run.id,
    })
    const updated = verificationQueries(store.db).updateJobsBodyUpdatedByTeamUserId({
      body: JSON.stringify(item),
      updated: item.updated,
      team: item.team,
      user,
      id: item.id,
      revision,
    })
    check(updated.changes === 1, '回答已更新，请刷新后再试', 409)
    recordQuality(store, item.team, run, '', '', item.verification)
    store.touch(item.team)
    return { at: result.at, status: result.status }
  })
}
