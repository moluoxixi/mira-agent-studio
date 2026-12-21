import type { Store } from '../../infrastructure/storage/store.ts'
import type { CaseFile } from '../staff/public.ts'
import { type Assignment, finalCase } from '@mira/domain/staff'
import { pendingJob, type WorkItem } from '@mira/domain/web'
import type { Origin } from '@mira/contracts/knowledge'
import type { ReviewMemory } from '@mira/domain/policy-doc'
import type { Run, Space } from '@mira/domain/types'
import { jobOrigins } from '../knowledge/public.ts'
import { digest } from '@mira/runner/guards'

export type JobRef = {
  id: string
  session: string
  owner: string
  updated: number
  status: WorkItem['status']
  assignment?: Assignment
  origins: Origin[]
  files: boolean
  operation: boolean
  blocked: boolean
  hash: string
  run?: string
}
export type MemoryRef = ReviewMemory & { scope: string; employee: string }
// The UI's revision time advances when a derived answer is withdrawn. Keep the
// source clock and business classification independent of that presentation.
export type StoredJob = WorkItem & { retentionSourceAt?: number; retentionBusiness?: boolean }
export type Group = {
  id: string
  sessions: Set<string>
  jobs: JobRef[]
  file?: CaseFile
  updated: number
  business: boolean
  pinned: boolean
  protected: boolean
  running: boolean
  active: boolean
}
type Conversation = { id: string; user: string; updated: number; pinned: boolean; hash: string }
export type RunRef = Pick<
  Run,
  | 'id'
  | 'user'
  | 'job'
  | 'parent'
  | 'status'
  | 'qualityBatch'
  | 'qualityKind'
  | 'staffCase'
  | 'commissionedBy'
  | 'at'
> & {
  hash: string
  hasDetails: boolean
}
export type Impact = {
  jobs: Set<string>
  memories: Set<string>
  groups: Set<Group>
}
export const emptyImpact = (): Impact => ({ jobs: new Set(), memories: new Set(), groups: new Set() })

function add<T>(map: Map<string, T[]>, key: string | undefined, item: T) {
  if (!key) return
  const rows = map.get(key) || []
  rows.push(item)
  map.set(key, rows)
}

// Retain only links and hashes in the working set. A large attachment, answer,
// document or generated file should not stay in memory for an entire sweep.
export class RetentionIndex {
  sessions = new Map<string, Conversation>()
  files = new Map<string, CaseFile>()
  jobs = new Map<string, JobRef>()
  memories = new Map<string, MemoryRef>()
  groups = new Map<string, Group>()
  bySession = new Map<string, Group>()
  byCase = new Map<string, Group>()
  runs = new Map<string, RunRef>()
  running = new Set<string>()
  private derivedMemories = new Map<string, string[]>()
  private derivedJobs = new Map<string, string[]>()
  private runLinks = new Map<string, string[]>()
  private jobRuns = new Map<string, string[]>()
  private caseRuns = new Map<string, string[]>()
  constructor(store: Store, team: Space) {
    const db = store.db
    for (const row of db
      .prepare('SELECT id,user,updated,body FROM conversations WHERE team=? ORDER BY rowid')
      .iterate(team.id)) {
      const id = String(row.id)
      this.sessions.set(id, {
        id,
        user: String(row.user),
        updated: Number(row.updated),
        pinned: !!JSON.parse(String(row.body)).pinned,
        hash: digest(String(row.body)),
      })
    }
    const proofs = new Set(team.employees?.map((e) => e.trial?.caseId))
    for (const row of db
      .prepare('SELECT body FROM staffCases WHERE team=? ORDER BY rowid')
      .iterate(team.id)) {
      const c = JSON.parse(String(row.body)) as CaseFile & { retentionErased?: boolean }
      if (c.retentionErased) continue
      this.files.set(c.id, c)
      const group = this.group('case/' + c.id)
      this.byCase.set(c.id, group)
      group.file = c
      group.business = true
      group.updated = c.updated
      group.active = !finalCase(c.status) && !c.scope.startsWith('sealed:')
      group.protected = !!(proofs.has(c.id) || c.child)
    }
    for (const row of db
      .prepare('SELECT employee,lane,body FROM staffMemories WHERE team=? ORDER BY rowid')
      .iterate(team.id)) {
      const m: MemoryRef = {
        ...JSON.parse(String(row.body)),
        scope: String(row.lane),
        employee: String(row.employee),
      }
      this.memories.set(m.id, m)
      add(this.derivedMemories, m.sourceJob, m.id)
      if (m.sourceCase && !m.sourceJob) add(this.derivedMemories, 'case/' + m.sourceCase, m.id)
    }
    for (const row of db.prepare('SELECT body FROM runs WHERE team=? ORDER BY rowid').iterate(team.id)) {
      const r = JSON.parse(String(row.body)) as Run
      const { id, user, job, parent, status, qualityBatch, qualityKind, staffCase, commissionedBy, at } = r
      this.runs.set(id, {
        id,
        user,
        job,
        parent,
        status,
        qualityBatch,
        qualityKind,
        staffCase,
        commissionedBy,
        at,
        hasDetails: !!(r.checkResult || r.verification),
        hash: digest(String(row.body)),
      })
      add(this.runLinks, parent, id)
      add(this.jobRuns, job, id)
      add(this.caseRuns, staffCase, id)
      if (qualityKind === 'review') add(this.runLinks, qualityBatch, id)
      if (status === 'running') {
        this.running.add(id)
        if (job) this.running.add(job)
        if (staffCase) this.running.add(staffCase)
        if (qualityBatch) this.running.add(qualityBatch)
      }
    }
    const ledger = new Map<string, string>()
    for (const row of db.prepare('SELECT id,job FROM operations WHERE team=?').iterate(team.id))
      ledger.set(String(row.id), String(row.job))
    const business = new Set(ledger.values())
    const previous = new Map<string, string>()
    for (const row of db
      .prepare('SELECT id,user,session,status,updated,body FROM jobs WHERE team=? ORDER BY rowid')
      .iterate(team.id)) {
      const j = JSON.parse(String(row.body)) as StoredJob
      const steps = j.progress?.steps || []
      const item: JobRef = {
        id: String(row.id),
        session: String(row.session),
        owner: String(row.user),
        updated: j.retentionSourceAt ?? Number(row.updated),
        status: row.status as WorkItem['status'],
        assignment: j.assignment,
        origins: jobOrigins(j),
        files: !!j.files?.length,
        operation:
          !!j.retentionBusiness ||
          !!j.operation ||
          steps.some((s) => s.kind === 'operation') ||
          business.has(j.id),
        // An independent operations row is the receipt of record. A remote
        // cancellation or an old operation without that row still needs the job.
        blocked: steps.some(
          (s) =>
            s.status === 'pending' ||
            (s.kind === 'agent' && s.remoteId && !['done', 'cancelled', 'declined'].includes(s.status)) ||
            (s.kind === 'operation' &&
              (s.status === 'uncertain' ||
                s.status === 'running' ||
                s.outcome === 'accepted' ||
                s.outcome === 'unknown' ||
                s.outcome === 'sending') &&
              ledger.get(s.id) !== j.id),
        ),
        hash: digest(String(row.body)),
        run: j.runId,
      }
      this.jobs.set(item.id, item)
      if (item.run) add(this.jobRuns, item.id, item.run)
      for (const h of j.history || [])
        if (h.runId && this.runs.get(h.runId)?.user === item.owner) add(this.jobRuns, item.id, h.runId)
      const fileId = item.assignment?.caseId
      const group = fileId ? this.group('case/' + fileId) : this.group('session/' + item.session)
      if (fileId && !this.files.has(fileId)) group.protected = true
      group.sessions.add(item.session)
      this.bySession.set(item.session, group)
      group.jobs.push(item)
      group.updated = Math.max(group.updated, item.updated)
      group.business ||= item.operation || !!fileId
      group.running ||=
        item.status === 'running' || this.running.has(item.id) || (!!item.run && this.running.has(item.run))
      group.active ||= pendingJob(item.status) || item.status === 'paused' || item.blocked
      add(this.derivedJobs, previous.get(item.session), item.id)
      // Jobs only puts completed turns into subsequent chat history. Failed
      // turns must not displace the last completed source or taint new work.
      if (item.status === 'done' && !j.withheld) previous.set(item.session, item.id)
      add(this.derivedJobs, item.assignment?.previous, item.id)
      for (const m of item.assignment?.memories || []) add(this.derivedJobs, 'memory/' + m.id, item.id)
    }
    for (const c of this.sessions.values()) {
      const group = this.bySession.get(c.id) || this.group('session/' + c.id)
      this.bySession.set(c.id, group)
      group.sessions.add(c.id)
      group.updated = Math.max(group.updated, c.updated)
      group.pinned ||= c.pinned
    }
    for (const [id, group] of this.byCase) {
      group.running ||= this.running.has(id)
      group.protected ||= !!(group.file?.parent && this.files.get(group.file.parent)?.child === id)
    }
  }
  private group(id: string) {
    let group = this.groups.get(id)
    if (!group) {
      group = {
        id,
        sessions: new Set(),
        jobs: [],
        updated: 0,
        business: false,
        pinned: false,
        protected: false,
        active: false,
        running: false,
      }
      this.groups.set(id, group)
    }
    return group
  }

  // A memory can refer to an answer which itself depends on other memories.
  // Traverse explicit edges only. Never match by display name, assistant or text.
  expand(
    impact: Impact,
    groups: Group[] = [],
    jobs: string[] = [],
    memories: string[] = [],
    allowedJobs?: Set<string>,
  ) {
    const queue: string[] = []
    const job = (id: string) => {
      if (!this.jobs.has(id) || impact.jobs.has(id) || (allowedJobs && !allowedJobs.has(id))) return
      impact.jobs.add(id)
      queue.push(id)
      const g = this.bySession.get(this.jobs.get(id)!.session)!
      impact.groups.add(g)
    }
    const memory = (id: string) => {
      if (!this.memories.has(id) || impact.memories.has(id)) return
      impact.memories.add(id)
      queue.push('memory/' + id)
    }
    for (const g of groups) {
      impact.groups.add(g)
      for (const j of g.jobs) job(j.id)
      if (g.file) queue.push('case/' + g.file.id)
    }
    jobs.forEach(job)
    memories.forEach(memory)
    for (let i = 0; i < queue.length; i++) {
      for (const id of this.derivedJobs.get(queue[i]) || []) job(id)
      for (const id of this.derivedMemories.get(queue[i]) || []) memory(id)
    }
    return impact
  }
  affectedRuns(impact: Impact, extra: Iterable<string> = []) {
    const ids = new Set(extra)
    for (const job of impact.jobs) for (const id of this.jobRuns.get(job) || []) ids.add(id)
    for (const g of impact.groups)
      if (g.file && g.jobs.every((j) => impact.jobs.has(j.id)))
        for (const id of this.caseRuns.get(g.file.id) || []) ids.add(id)
    for (const id of ids) for (const next of this.runLinks.get(id) || []) ids.add(next)
    return ids
  }
}
