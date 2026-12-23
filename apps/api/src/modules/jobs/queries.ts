import { actions, operationResult, publicProgress } from '../operations/public.ts'
import { jobSourcesVisible } from '../knowledge/public.ts'
import { exportCheck } from '../governance/public.ts'
import { approvalRequestId, mayProcess } from './approvals.ts'
import { canPublish, type Action } from '@mira/domain/types'
import { itemRevision, type WorkList, type WorkItem, type WorkSummary } from '@mira/domain/web'
import type { Conversation } from '@mira/contracts/jobs'
import { text } from '@mira/runner/guards'
import { type StoredConversation, parse, type JobRepository } from './repository.ts'

// Conversation titles can be renamed and are shared by all turns. Only a
// readable task owned by the viewer gets its own bounded question preview.
function taskTitle(question: unknown, fallback: string) {
  if (typeof question !== 'string') return fallback
  const chars = [...question.replace(/\s+/g, ' ').trim()]
  return chars.length > 64 ? chars.slice(0, 64).join('') + '…' : chars.join('') || fallback
}

const withheldReason = '相关资料的访问权限已变化，本轮内容已隐藏。'
const meta = (j: WorkItem, title: string): WorkSummary => ({
  id: j.id,
  by: j.by,
  owner: j.owner,
  agent: j.agent,
  name: j.name,
  icon: j.icon,
  v: j.v,
  session: j.session,
  created: j.created,
  updated: j.updated,
  due: j.due,
  status: j.status,
  attempt: j.attempt,
  reason: j.reason,
  operationName: j.operationName,
  error: j.error,
  needsApproval: j.needsApproval,
  requiredApproval: j.requiredApproval,
  via: j.via,
  requestedBy: j.assignment?.by,
  assignedReviewer: j.assignedReviewer,
  pauseReason: j.pauseReason,
  replaces: j.replaces,
  deadline: j.deadline,
  title,
})
export function agentTasks(repo: JobRepository, user: string, teamId: string, agent: string) {
  const { team, me } = repo.store.space(user, teamId)
  return repo.store.db
    .prepare(
      "SELECT body FROM jobs WHERE team=? AND user=? AND json_extract(body,'$.agent')=? AND json_extract(body,'$.via')='a2a' ORDER BY updated DESC",
    )
    .all(teamId, user, agent)
    .map((r) => parse<WorkItem>(r))
    .filter((j) => repo.canRead(team, me, repo.session(j.session).value) && jobSourcesVisible(team, j))
}
export function list(repo: JobRepository, user: string, x: Action): WorkList {
  const { team, me } = repo.store.space(user, x.team)
  const rows = repo.store.db
    .prepare('SELECT scope,body FROM conversations WHERE team=? AND user=? ORDER BY updated DESC')
    .all(team.id, user)
  const visible = new Map<string, Conversation>()
  const scopeCache = new Map<string, string>()
  for (const row of rows) {
    const c = parse<StoredConversation>(row)
    if (!repo.canRead(team, me, c)) continue
    const key = c.agent + '@' + c.v
    if (!scopeCache.has(key)) {
      try {
        scopeCache.set(
          key,
          repo.runtime.resolve(user, { id: c.agent, team: team.id, mode: 'live', rev: c.v, text: '查询' })
            .scope,
        )
      } catch {
        scopeCache.set(key, '')
      }
    }
    const { access, owner, team: source, ...publicView } = c
    visible.set(c.id, { ...publicView, current: scopeCache.get(key) === row.scope })
  }
  // Search only private text of this user's accessible conversations. Never return other hits.
  const term = x.search ? text(x.search, 100, 0).toLowerCase() : ''
  if (term) {
    const matches = repo.store.db
      .prepare(
        "SELECT id,session,json_extract(body,'$.text') AS question,json_extract(body,'$.answer') AS answer FROM jobs WHERE team=? AND user=? AND (instr(lower(json_extract(body,'$.text')),?) OR instr(lower(json_extract(body,'$.answer')),?)) ORDER BY rowid DESC",
      )
      .all(team.id, user, term, term)
    for (const row of matches) {
      const c = visible.get(String(row.session))
      if (!c || c.match || !jobSourcesVisible(team, repo.record(String(row.id)))) continue
      const content = [row.question, row.answer].map(String).find((v) => v.toLowerCase().includes(term))
      if (!content) continue
      const at = content.toLowerCase().indexOf(term)
      c.match =
        (at > 16 ? '…' : '') +
        content.slice(Math.max(0, at - 16), at + term.length + 48).replace(/\s+/g, ' ') +
        (content.length > at + term.length + 48 ? '…' : '')
    }
  }
  const conversations = [...visible.values()].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated,
  )
  const jobs: WorkSummary[] = [],
    approvals: WorkSummary[] = []
  const tasks = repo.store.db
    .prepare(
      "SELECT CASE WHEN user=? THEN substr(json_extract(body,'$.text'),1,65) END AS question, json_remove(body,'$.files','$.text','$.evidence','$.collaborators','$.answer','$.history','$.dataVerification','$.policyVerification','$.verification','$.progress.artifacts') AS body FROM jobs WHERE team=? AND (user=? OR (status='approval' AND ?=1)) ORDER BY updated DESC,rowid DESC",
    )
    .all(
      user,
      team.id,
      user,
      Number(canPublish(me.role) || team.business?.rules.some((r) => r.approvers.includes(me.id)) || false),
    )
  for (const row of tasks) {
    const j = parse<WorkItem>(row)
    const readable = jobSourcesVisible(team, j)
    if (j.owner === user && visible.has(j.session)) {
      const summary = meta(
        j,
        readable ? taskTitle(row.question, visible.get(j.session)!.title) : '内容已隐藏',
      )
      if (readable) summary.actions = actions(j.progress)
      else {
        // Model follow-up questions and review notes can quote a withdrawn source.
        summary.withheld = true
        summary.error = withheldReason
        summary.reason = undefined
        summary.operationName = undefined
      }
      jobs.push(summary)
    }
    if (readable && mayProcess(team, me, j)) {
      const steps = actions(j.progress, true)
      approvals.push({
        ...meta(j, j.name + (steps?.length ? ' · 操作审批' : ' · 运行申请')),
        approvalRequestId: approvalRequestId(j),
        ...(j.assignment?.lane === 'personal' ? { reason: '个人委托，请仅核对本次审批所需信息' } : {}),
        actions: steps,
      })
    }
  }
  const session = x.session ? text(x.session) : ''
  const denied = exportCheck(repo.store, team, user)
  const items =
    session && visible.has(session)
      ? repo.items(session).map((j) => {
          const {
            progress,
            environments: _,
            submissionStamp: _submission,
            legacyReview: _legacy,
            approvalCommands: _commands,
            ...visible
          } = j
          if (jobSourcesVisible(team, j))
            return {
              ...visible,
              ...publicProgress(progress, j.status === 'done', true),
              operationResult: operationResult(repo.store, team, user, j),
              answerDenied: denied(j, 'answer') || undefined,
              attachmentDenied: j.files.length ? denied(j, 'attachment') || undefined : undefined,
              artifactDenied: denied(j, 'artifact') || undefined,
            }
          return {
            ...visible,
            withheld: true,
            text: '',
            files: [],
            operation: undefined,
            answer: '',
            policyVerification: undefined,
            dataVerification: undefined,
            verification: undefined,
            origins: undefined,
            sources: [],
            evidence: [],
            collaborators: [],
            history: [],
            reason: undefined,
            operationName: undefined,
            error: withheldReason,
          }
        })
      : []
  if (items.length) {
    const rating = repo.store.db.prepare(
      "SELECT json_extract(body,'$.rating') AS rating FROM runs WHERE team=? AND id=? AND json_extract(body,'$.user')=?",
    )
    for (const item of items)
      if (item.runId) item.rating = rating.get(team.id, item.runId, user)?.rating as WorkItem['rating']
  }
  // The browser may keep unchanged answers and extracted files between polls.
  // Only send identifiers after rechecking the conversation owner's access.
  const known = x.known
  if (known && typeof known === 'object' && !Array.isArray(known)) {
    const order = items.map((j) => j.id)
    return {
      conversations,
      jobs,
      approvals,
      order,
      items: items.filter((j) => !Object.hasOwn(known, j.id) || known[j.id] !== itemRevision(j)),
    }
  }
  return { conversations, jobs, approvals, items }
}
