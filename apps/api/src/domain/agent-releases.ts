import type { Member } from '@mira/contracts/identity'
import type { AgentConfig } from '@mira/contracts/agents'
import {
  type Agent,
  type Run,
  type Space,
  type TestProof,
  canPublish,
  isEditor,
  scoreChecks,
} from '@mira/domain/types'
import { skillRight } from '@mira/domain/skill-access'
import { expectation, ruleVersion } from '@mira/domain/quality'
import { check, fingerprint, trialHash } from './core.ts'

// Capture the evidence once. A later trial must never silently replace the one reviewed.
export function captureProof(team: Space, agent: Agent, config: AgentConfig, runs: Run[]): TestProof {
  const hash = trialHash(team, config, agent.id)
  const version = config === agent.draft ? undefined : agent.releases.find((v) => v.config === config)?.v
  const trials = runs.filter(
    (r) =>
      r.agentId === agent.id &&
      r.v === null &&
      r.hash === hash &&
      r.qualityVersion === version &&
      (version !== undefined || r.rev === agent.rev),
  )
  const eligible = trials.filter(
    (r) =>
      (r.checkRev || 0) === (agent.checkRev || 0) &&
      r.checkStamp &&
      agent.checks?.some(
        (c) =>
          c.id === r.checkId &&
          fingerprint(c) === r.checkStamp &&
          (!c.rule || r.qualityRuleVersion === ruleVersion),
      ),
  )
  return {
    rev: agent.rev,
    hash,
    checkRev: agent.checkRev || 0,
    ruleVersion,
    runId: trials.find((r) => r.status === 'done')?.id,
    score: scoreChecks(agent.checks, eligible),
    checks: (agent.checks || []).map((c) => {
      const result = eligible.find((r) => r.checkId === c.id)
      return {
        id: c.id,
        stamp: fingerprint(c),
        required: c.required ?? !!team.requireTests,
        runId: result?.id,
        passed: result?.status === 'done' ? result.passed : undefined,
        ...(!result?.qualityBatch ? { question: c.question, expected: expectation(c) } : {}),
      }
    }),
  }
}
export function validateProof(team: Space, agent: Agent, hash: string, proof: TestProof) {
  check(
    !agent.checks?.some((c) => c.rule) || proof.ruleVersion === ruleVersion,
    '评分规则已变化，请重新试跑并提交审核',
    409,
  )
  check(
    proof.hash === hash &&
      proof.rev === agent.rev &&
      proof.checkRev === (agent.checkRev || 0) &&
      proof.checks.length === (agent.checks?.length || 0) &&
      agent.checks?.every((c, i) => fingerprint(c) === proof.checks[i]?.stamp) !== false,
    '发布依据已变化，请重新提交审核',
    409,
  )
  check(!team.requireTests || proof.runId, '团队要求先成功试跑，并通过所有必过的测试问题')
  check(
    proof.checks.every(
      (c, i) =>
        !(c.required || (agent.checks?.[i]?.required ?? team.requireTests)) || (c.runId && c.passed === true),
    ),
    '必过测试未完成或未通过，请先成功试跑并核对各题差异',
  )
}
export const availableForReview = (team: Space, m: Member, at = Date.now()) =>
  !m.digital && canPublish(m.role) && !team.absences?.some((a) => a.user === m.id && a.until > at)
export function reviewers(team: Space, applicant: string, config: AgentConfig, at = Date.now()) {
  return team.members.filter(
    (m) =>
      m.id !== applicant &&
      availableForReview(team, m, at) &&
      config.skills.every((b) => team.skills.some((s) => s.id === b.id && skillRight(s, m, 'publish'))),
  )
}
export function refreshAssignments(team: Space, now = Date.now()) {
  for (const r of team.reviews || []) {
    if (r.status !== 'pending') continue
    const a = team.agents.find((a) => a.id === r.agent)
    if (!a || !team.members.some((m) => m.id === r.user && isEditor(m.role))) continue
    if (a.checks?.some((c) => c.rule) && r.proof?.ruleVersion !== ruleVersion) {
      r.status = 'expired'
      r.decided = now
      r.reason = '评分规则已变化，请重新试跑并提交审核'
      continue
    }
    const cfg = r.restore ? a.releases.find((v) => v.v === r.restore)?.config : a.draft
    if (!cfg) continue
    const eligible = reviewers(team, r.user, cfg, now)
    const active = eligible.find((m) => m.id === r.assigned)
    const overdue = !!r.assigned && (!r.deadline || now >= r.deadline)
    if (active && !overdue) continue
    const delegate = team.absences?.find((x) => x.user === r.assigned && x.until > now)?.delegate
    const next =
      eligible.find((m) => m.id === delegate) || eligible.find((m) => m.id !== r.assigned) || active
    if (r.assigned !== next?.id || overdue) {
      r.transfers ??= []
      r.transfers.push({
        at: now,
        from: r.assigned,
        to: next?.id,
        reason: overdue ? '超时提醒' : next ? '重新指派' : '等待分配',
      })
      r.assigned = next?.id
      r.deadline = next ? now + (team.reviewHours || 24) * 3600000 : undefined
    }
  }
}
