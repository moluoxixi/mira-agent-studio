import { privateScope } from '../../domain/core.ts'
import { qualityQueries } from './repository.generated.ts'
// POST /api/quality. Store initializes the single 'quality' table, also
// included in PostgreSQL replication. Jobs.pump calls tickQuality(store).
// On a completed answer call recordQuality(store, team.id, run, question,
// answer, verification). Workroom renders <QualityFeedback :run-id="item.runId" />.
export { initQuality, cleanRule, cleanQuestion, recordQuality } from './quality-data.ts'
import type { Action } from '@mira/domain/types'
import { defaultPolicy } from '@mira/domain/quality-report'
import { allow, check, fingerprint, required, text } from '@mira/runner/guards'
import { generate, type Generate } from '../models/public.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import { context, findRun, get, managesAgent, rows, selectAgent, type Context } from './quality-data.ts'
import { batchHistory, batchProgress, cancelBatch, reviewQuestions, runBatch } from './quality-runs.ts'
import { caseView, handleCase, notifications, submitFeedback } from './quality-cases.ts'
import type { Issue } from '../../domain/quality-records.ts'
import {
  afterHours,
  configure,
  consent,
  decisions,
  policyOf,
  policyView,
  readEvidence,
  recordOpinion,
  reviewView,
  runReview,
  sample,
  savePolicy,
  type Assessment,
  type Settings,
} from './quality-review.ts'
import { exportReport, report } from './quality-report.ts'

function board(ctx: Context, x: Action) {
  const { store, team, me } = ctx
  const agent = x.agent ? team.agents.find((a) => a.id === x.agent) : undefined
  check(!x.agent || agent, '请选择当前团队的 Agent')
  const manage = managesAgent(me, agent)
  const settings = agent && policyOf(ctx, agent.id)
  const issues = rows<Issue>(store, team.id, 'case', agent?.id).flatMap((i) => caseView(ctx, i) || [])
  const reviews = rows<Assessment>(store, team.id, 'assessment', agent?.id).flatMap(
    (r) => reviewView(ctx, r) || [],
  )
  return {
    manage,
    issues,
    reviews,
    notices: notifications(ctx),
    policy: manage ? policyView(settings) : defaultPolicy(),
    canExport: me.role === 'owner' || manage,
    report: report(ctx, x),
  }
}

export async function qualityApi(store: Workspace, user: string, x: Action, generateFn: Generate = generate) {
  const ctx = context(store, user, x.team)
  const engine = { generate: generateFn }
  switch (x.op) {
    case 'board':
      return board(ctx, x)
    case 'report':
      return report(ctx, x)
    case 'export':
      return exportReport(ctx, x)
    case 'batch':
      return runBatch(ctx, x, engine)
    case 'progress':
      return batchProgress(ctx, x)
    case 'stop':
      return cancelBatch(ctx, x)
    case 'history':
      return batchHistory(ctx, selectAgent(ctx, x.agent))
    case 'reviewQuestions':
      return reviewQuestions(ctx, text(x.id))
    case 'feedback':
      return store.atomic(() => submitFeedback(ctx, x))
    case 'handle':
      return store.atomic(() => handleCase(ctx, x))
    case 'read':
      return notifications(ctx, text(x.id))
    case 'policy':
      return store.atomic(() => configure(ctx, x))
    case 'recipients':
    case 'consent':
      return store.atomic(() => consent(ctx, x))
    case 'sample':
      return store.atomic(() => ({ count: sample(ctx, x.agent).length }))
    case 'evidence':
      return readEvidence(ctx, x)
    case 'human':
      return store.atomic(() => recordOpinion(ctx, x))
    case 'ai':
      return runReview(ctx, text(x.runId), engine)
    default:
      check(false, '未知的质量管理操作')
  }
}

const pumping = new WeakSet<Workspace>()
export async function tickQuality(store: Workspace, generateFn: Generate = generate, now = Date.now()) {
  if (pumping.has(store)) return 0
  pumping.add(store)
  let count = 0
  try {
    const due = qualityQueries(store.db).listQualityTeamIdByKind({ due: now })
    for (const row of due) {
      const teamId = String(row.team),
        id = String(row.id)
      const p = get<Settings>(store, teamId, 'policy', id)
      if (!p) continue
      const test = !!p.nextTest && p.nextTest <= now,
        review = !!p.nextReview && p.nextReview <= now
      if (!test && !review) continue
      // Claim each slot before the first await. A dashboard refresh or a new
      // process cannot replay the same scheduled interval.
      if (test) p.nextTest = afterHours(p.retestHours, now)
      if (review) p.nextReview = afterHours(p.reviewHours, now)
      delete p.warning
      savePolicy(store, teamId, p)
      count++
      if (store.control) await store.control.flush()
      const current = () => {
        const ctx = context(store, p.owner, teamId)
        selectAgent(ctx, id, true)
        allow(p.access === privateScope(ctx.me) && policyOf(ctx, id)?.rev === p.rev)
        return ctx
      }
      // An ineligible human reviewer must not stop the separate sample suite.
      const warnings: string[] = []
      if (review) {
        try {
          const chosen = sample(current(), id)
          if (p.model) {
            let remaining = 20
            for (const item of chosen) {
              const ctx = current(),
                view = reviewView(ctx, item)
              if (!view?.canAI || view.pending || !remaining) continue
              const last = required(get<Assessment>(store, teamId, 'assessment', item.id))
              const history = decisions(ctx, required(findRun(store, teamId, item.id)), last).valid
              const ai = history.findLast((o) => o.kind === 'ai')
              const human = history.findLast((o) => o.kind === 'human')
              if (ai?.ruleVersion === item.ruleVersion && (!human || ai.at >= human.at)) continue
              remaining--
              const result = await runReview(ctx, item.id, { generate: generateFn })
              if (result.error && !warnings.length) warnings.push('部分评审未完成，请查看抽查记录。')
            }
          }
        } catch {
          warnings.push('抽查未完成，请核对负责人、复核人和评审模型权限。')
        }
      }
      if (test) {
        try {
          const ctx = current(),
            agent = selectAgent(ctx, id, true)
          if (!agent.live || p.testStamp !== fingerprint(agent.checks || [])) {
            warnings.push('上线版本已下架或题集已变化，请确认样例后重设定期复测。')
            delete p.nextTest
          } else
            await runBatch(
              ctx,
              {
                op: 'batch',
                agent: id,
                version: agent.live,
                rev: agent.rev,
                policyRev: p.rev,
                checkRev: agent.checkRev || 0,
                confirm: true,
              },
              { generate: generateFn },
              true,
            )
        } catch {
          warnings.push('复测未完成，请核对负责人、题库和本机模型权限。')
        }
      }
      p.warning = warnings.join('') || undefined
      if (get<Settings>(store, teamId, 'policy', id)?.rev === p.rev) savePolicy(store, teamId, p)
      store.touch(teamId)
      if (store.control) await store.control.flush()
    }
    return count
  } finally {
    pumping.delete(store)
  }
}
