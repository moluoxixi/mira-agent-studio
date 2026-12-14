import type { Store } from './store.ts'
import type { Run } from '../shared/types.ts'
import type { TaskStep } from '../shared/execution.ts'
import type { RetentionResult, copyLabels, holdLabels } from '../shared/retention.ts'
import type { Issue } from './quality-cases.ts'
import type { Kind } from './quality-data.ts'
import type { Group, Impact, JobRef, RetentionIndex, StoredJob } from './retention-index.ts'
import { fingerprint, required } from './core.ts'

type Copy = keyof typeof copyLabels
export type Reason = keyof typeof holdLabels
export const qualityKey = (kind: Kind, id: string) => kind + '/' + id

// A pending peer cancellation (or a legacy operation without an independent
// receipt) may still receive a callback after the original member has left.
// Keep only the lookup and approval fields, never prompts, arguments or results.
function lookupSteps(j: StoredJob): TaskStep[] {
  return (j.progress?.steps || [])
    .filter(
      (s) =>
        s.status === 'pending' ||
        (s.kind === 'agent' && s.remoteId && !['done', 'cancelled', 'declined'].includes(s.status)) ||
        (s.kind === 'operation' &&
          (['running', 'uncertain'].includes(s.status) ||
            ['accepted', 'unknown', 'sending'].includes(s.outcome || ''))),
    )
    .map(
      ({
        id,
        kind,
        status,
        at,
        updated,
        parent,
        service,
        tool,
        outcome,
        runId,
        remoteId,
        remoteStatus,
        approvedBy,
        approvedAt,
        proof,
        peerId,
        peerVersion,
      }) => ({
        id,
        kind,
        status,
        at,
        updated,
        parent,
        service,
        tool,
        outcome,
        runId,
        remoteId,
        remoteStatus,
        approvedBy,
        approvedAt,
        proof,
        peerId,
        peerVersion,
        name: '',
        route: '',
        binding: '',
        args: {},
        label: '待核对',
      }),
    )
}

// Do not spread a WorkItem when redacting it. Progress, history, evidence,
// generated files, approval parameters and even failure strings can contain text.
function withoutOutput(
  j: StoredJob,
  ref: JobRef,
  at: number,
  removeFiles: boolean,
  entire: boolean,
): StoredJob {
  return {
    id: j.id,
    team: j.team,
    session: j.session,
    owner: j.owner,
    by: j.by,
    agent: j.agent,
    v: j.v,
    name: j.name,
    icon: j.icon,
    created: j.created,
    updated: Math.max(at, j.updated + 1),
    due: j.due,
    status: j.status,
    attempt: j.attempt,
    retentionSourceAt: ref.updated,
    retentionBusiness: ref.operation,
    via: j.via,
    messageId: j.messageId,
    caller: j.caller,
    assignment: j.assignment,
    runId: j.runId,
    text: entire ? '' : j.text,
    files: removeFiles || entire ? [] : j.files,
    answer: '',
    sources: [],
    skills: [],
    history: [],
    progress: ref.blocked ? { steps: lookupSteps(j) } : undefined,
    approvalSeal: ref.blocked ? j.approvalSeal : undefined,
    withheld: true,
    resourceStamp: 'retention:erased',
    origins: [],
  }
}

// Keep billing, release evidence and the isolation lease, including a pending
// cleanup receipt. The operations service still needs the run ID for lookup.
function withoutDetails(r: Run): Run {
  const {
    id,
    at,
    user,
    by,
    agentId,
    agent,
    v,
    rev,
    model,
    modelId,
    inputTokens,
    outputTokens,
    cost,
    estimated,
    trace,
    parent,
    parentSpan,
    job,
    staffCase,
    commissionedBy,
    telemetryId,
    isolation,
    ms,
    tokens,
    status,
    calls,
    hash,
    checkId,
    checkRev,
    checkStamp,
    passed,
    qualityKind,
    qualityBatch,
    qualityVersion,
  } = r
  return {
    id,
    at,
    user,
    by,
    agentId,
    agent,
    v,
    rev,
    model,
    modelId,
    inputTokens,
    outputTokens,
    cost,
    estimated,
    trace,
    parent,
    parentSpan,
    job,
    staffCase,
    commissionedBy,
    telemetryId,
    isolation,
    ms,
    tokens,
    status,
    calls,
    hash,
    checkId,
    checkRev,
    checkStamp,
    passed,
    qualityKind,
    qualityBatch,
    qualityVersion,
    skills: [],
    mcp: [],
  }
}

export class Changes {
  result: RetentionResult
  ids: string[] = []
  private actions: (() => void)[] = []
  private store: Store
  private team: string
  constructor(store: Store, team: string, at: number) {
    this.result = { at, count: 0, held: {}, copies: {} }
    this.store = store
    this.team = team
  }
  hold(reason: Reason) {
    this.result.held[reason] = (this.result.held[reason] || 0) + 1
  }
  add(key: unknown, action: () => void, copy?: Copy) {
    this.ids.push(fingerprint(key))
    this.actions.push(action)
    if (copy) this.result.copies[copy] = (this.result.copies[copy] || 0) + 1
  }
  execute() {
    for (const write of this.actions) write()
    if (this.actions.length) {
      this.store.touch(this.team)
      this.store.revision++
    }
  }
}

function cleanQuality(
  store: Store,
  team: string,
  changes: Changes,
  runs: Set<string>,
  rows: Set<string>,
  departed?: string,
) {
  if (!runs.size && !rows.size && !departed) return
  const db = store.db
  const drop = db.prepare('DELETE FROM quality WHERE team=? AND kind=? AND id=?')
  const change = db.prepare("UPDATE quality SET body=? WHERE team=? AND kind='case' AND id=?")
  for (const row of db
    .prepare("SELECT kind,id,body,updated FROM quality WHERE team=? AND kind<>'policy' ORDER BY rowid")
    .iterate(team)) {
    const kind = row.kind as Kind,
      id = String(row.id)
    const selected = rows.has(qualityKey(kind, id))
    let remove = selected || (['answer', 'assessment', 'grant'].includes(kind) && runs.has(id))
    const data = JSON.parse(String(row.body))
    if (kind === 'notice' && (runs.has(data.run) || (departed && data.recipient === departed))) remove = true
    if (kind === 'grant' && (runs.has(data.run) || (departed && data.reviewer === departed))) remove = true
    if (kind === 'case' && !remove) {
      const issue = data as Issue
      const reports = issue.reports.filter((r) => !runs.has(r.run) && (!departed || r.user !== departed))
      const unassign = !!departed && issue.assignee === departed
      if (reports.length === issue.reports.length && !unassign) continue
      if (reports.length) {
        // A merged issue may also belong to other reporters. Never remove their
        // observations. Unattributable review comments cannot survive a source.
        if (reports.length !== issue.reports.length)
          issue.history = issue.history.map((e) => ({ ...e, reason: '' }))
        issue.reports = reports
        if (unassign) {
          delete issue.assignee
          delete issue.reviewer
          if (issue.status === 'assigned') issue.status = 'open'
        }
        issue.rev++
        changes.add([kind, id, row.body], () => change.run(JSON.stringify(issue), team, id), 'reviews')
        continue
      }
      remove = true
    }
    if (remove)
      changes.add(
        [kind, id, row.updated, row.body],
        () => drop.run(team, kind, id),
        selected ? undefined : 'reviews',
      )
  }
}

export type Targets = {
  entire: Set<Group>
  impact: Impact
  files: Set<string>
  originalMemories: Set<string>
  samples: Set<string>
  runs: Set<string>
  departed?: string
}
export function planCopies(
  store: Store,
  team: string,
  index: RetentionIndex,
  changes: Changes,
  targets: Targets,
) {
  const { entire, impact, files, samples, departed } = targets
  const db = store.db,
    at = changes.result.at
  const deleteJob = db.prepare('DELETE FROM jobs WHERE team=? AND id=?')
  const deleteSession = db.prepare('DELETE FROM conversations WHERE team=? AND id=?')
  const deleteMemory = db.prepare('DELETE FROM staffMemories WHERE team=? AND id=?')
  const updateJob = db.prepare('UPDATE jobs SET body=?,updated=? WHERE team=? AND id=?')
  const updateCase = db.prepare('UPDATE staffCases SET body=? WHERE team=? AND id=?')
  for (const group of entire) {
    for (const id of group.sessions) {
      const s = index.sessions.get(id)
      if (!s) continue
      if (group.jobs.some((j) => j.session === id && j.blocked)) {
        // Keep a non-readable destination for a late cancellation receipt.
        // A future membership can never match this conversation's access.
        changes.add(['locked-session', id, s.hash], () =>
          db
            .prepare(
              `UPDATE conversations SET scope='retention:erased',
          body=json_set(body,'$.access','retention:erased','$.title','待核对') WHERE team=? AND id=?`,
            )
            .run(team, id),
        )
      } else changes.add(['session', id, s.hash], () => deleteSession.run(team, id))
    }
    const c = group.file
    if (c) {
      if (c.lane === 'post' && (c.event || c.requestHash)) {
        // Keeping the nonce prevents an old signed event or an old form from
        // issuing another order. The business body and event reference go away.
        const shell = {
          id: c.id,
          team,
          staff: c.staff,
          scope: c.scope,
          lane: c.lane,
          nonce: c.nonce,
          requestHash: c.requestHash,
          postGrant: c.postGrant,
          created: c.created,
          updated: c.updated,
          ended: c.ended,
          status: c.status,
          rev: c.rev + 1,
          deadline: c.deadline,
          events: [],
          instruction: '',
          agent: c.agent,
          title: '正文已到期',
          retentionErased: true,
        }
        changes.add(['case', c], () =>
          db
            .prepare('UPDATE staffCases SET body=?,alarm=NULL WHERE team=? AND id=?')
            .run(JSON.stringify(shell), team, c.id),
        )
      } else
        changes.add(['case', c], () =>
          db.prepare('DELETE FROM staffCases WHERE team=? AND id=?').run(team, c.id),
        )
    }
  }
  for (const id of impact.memories) {
    const m = required(index.memories.get(id))
    changes.add(
      ['memory', id, m],
      () => deleteMemory.run(team, id),
      targets.originalMemories.has(id) ? undefined : 'memories',
    )
  }
  const reducedCases = new Set<string>()
  for (const id of impact.jobs) {
    const j = required(index.jobs.get(id)),
      group = required(index.bySession.get(j.session))
    if (entire.has(group) && !j.blocked) {
      changes.add(['job', id, j.hash], () => deleteJob.run(team, id), 'replies')
      continue
    }
    changes.add(
      ['output', id, j.hash, files.has(id)],
      () => {
        const raw = required(db.prepare('SELECT body FROM jobs WHERE team=? AND id=?').get(team, id))
        const value = withoutOutput(JSON.parse(String(raw.body)), j, at, files.has(id), entire.has(group))
        updateJob.run(JSON.stringify(value), value.updated, team, id)
      },
      'replies',
    )
    const c = group.file
    if (c && !entire.has(group) && !reducedCases.has(c.id)) {
      reducedCases.add(c.id)
      const next = {
        ...c,
        rev: c.rev + 1,
        conclusion: undefined,
        events: c.events.map((e) => ({ ...e, note: undefined })),
      }
      changes.add(['case-notes', c], () => updateCase.run(JSON.stringify(next), team, c.id))
    }
  }
  const runs = index.affectedRuns(impact, targets.runs)
  const updateRun = db.prepare('UPDATE runs SET body=? WHERE id=? AND team=?')
  for (const id of runs) {
    const r = index.runs.get(id)
    if (!r || r.status === 'running') continue
    changes.add(
      ['run', id, r.hash],
      () => {
        const run = required(db.prepare('SELECT body FROM runs WHERE id=? AND team=?').get(id, team))
        updateRun.run(JSON.stringify(withoutDetails(JSON.parse(String(run.body)))), id, team)
      },
      'runs',
    )
  }
  cleanQuality(store, team, changes, runs, samples, departed)
}
