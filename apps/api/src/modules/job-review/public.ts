import type { Member } from '@mira/contracts/identity'
import type { Space } from '@mira/domain/types'
import type { WorkItem } from '@mira/domain/web'
import { eligibleForTool } from '../operation-policy/public.ts'
import { jobSourcesCurrent } from '../library-access/public.ts'
import { fingerprint } from '@mira/runner/guards'

const approvalWindow = 24 * 60 * 60 * 1000
// A job revision is monotonically incremented by JobRepository.save. The same
// step (and therefore the same content proof) can be submitted more than once.
export function approvalRequestId(j: WorkItem) {
  const step = j.progress?.steps.find((s) => s.status === 'review')
  return fingerprint([
    j.team,
    j.id,
    j.attempt,
    j.updated,
    j.due,
    j.assignedReviewer,
    j.deadline,
    step?.id,
    step?.proof,
  ])
}
export function subject(j: WorkItem) {
  const step = j.progress?.steps.find((s) => s.status === 'review')
  if (step)
    return step.kind === 'operation' && step.service && step.tool
      ? { service: step.service, cap: step.tool }
      : undefined
  return j.operation
}
export function qualified(team: Space, m: Member, j: WorkItem) {
  if (m.id === j.owner || m.id === j.assignment?.by) return false
  const op = subject(j)
  if (!eligibleForTool(team, m, op)) return false
  return jobSourcesCurrent(team, j, m.id)
}
export function mayProcess(team: Space, m: Member, j: WorkItem) {
  return (
    j.team === team.id &&
    j.status === 'approval' &&
    qualified(team, m, j) &&
    j.assignedReviewer === m.id &&
    !!j.deadline &&
    j.deadline > Date.now()
  )
}
// A delegate must qualify independently. An empty queue is a visible problem,
// never a reason to weaken the rule or to approve the request automatically.
export function assignReviewer(team: Space, j: WorkItem, now = Date.now()) {
  if (j.status !== 'approval') return false
  const candidates = team.members.filter((m) => qualified(team, m, j))
  const prior = j.assignedReviewer
  const index = candidates.findIndex((m) => m.id === prior)
  const expired = !!j.deadline && j.deadline <= now
  if (index >= 0 && !expired) return false
  const proxy = team.absences?.find((a) => a.user === prior && a.until > now)?.delegate
  const chosen =
    candidates.find((m) => m.id === proxy) || candidates[(index + 1) % Math.max(1, candidates.length)]
  if (!chosen && !prior && j.deadline === 0) return false
  j.assignedReviewer = chosen?.id
  j.deadline = chosen ? now + (team.reviewHours ? team.reviewHours * 3600000 : approvalWindow) : 0
  if (!chosen) j.error = '没有其他人同时具备审批资格和依据访问权，请管理员前往团队成员或业务权限分配'
  else
    j.error = expired
      ? chosen.id === prior
        ? '审批超时，已再次提醒'
        : '审批超时，已转交其他合格人员'
      : undefined
  return true
}
