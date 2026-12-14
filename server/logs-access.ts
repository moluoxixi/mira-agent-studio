import type { Store } from './store.ts'
import { canPublish, isEditor, type Run, type Space, type Member } from '../shared/types.ts'
import type { StaffCase } from '../shared/staff.ts'
import type { WorkItem } from '../shared/web.ts'
import type { LogRow, LogInput } from '../shared/logs.ts'
import type { GatewaySpace } from '../shared/gateway.ts'
import { gatewayTableKey } from './gateway.ts'
import { assigned } from './gateway-data.ts'
import { gatewayTrust, trustRevision } from './gateway-trust.ts'
import { activeGateway } from './logs-safe.ts'
import { canUse, fingerprint } from './core.ts'
import { postVisible, privateScope, visible } from './staff-policy.ts'
import { jobSourcesVisible, libraryScope, sourcesAvailable } from './library-access.ts'
import { effectiveEdition } from '../shared/policy-doc.ts'
import { original } from './policy-doc-source.ts'
import { eligibleForTool } from './business-policy.ts'
import { canReadRoot } from './billing-access.ts'

type JobScope = Pick<WorkItem, 'owner' | 'assignment' | 'agent'> & { access?: string; sources: boolean }
type CaseScope = Pick<StaffCase, 'lane' | 'staff' | 'postGrant' | 'delegatedUntil'> & { scope: string }

// Construct a fresh resolver per request. No membership, source authorization or
// job-derived permission survives an export, re-open, or page request.
export function logAccess(store: Store, team: Space, me: Member) {
  const manager = me.role === 'owner'
  const jobs = new Map<string, JobScope | undefined>()
  const cases = new Map<string, CaseScope | undefined>()
  const billingRoots = new Map<string, boolean>()
  const agents = new Map(team.agents.map((a) => [a.id, a]))
  const employees = new Map(team.employees?.map((e) => [e.id, e]))
  const self = privateScope(me)
  const operations = new Map<string, boolean>()
  const hasOperations = !!store.db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='operations'")
    .get()
  // Operations are reported by the business service. Only consult its live
  // authorization tuple here, never the request, receipt payload or amount.
  function operationAccess(id: string) {
    if (!hasOperations) return
    if (!operations.has(id)) {
      const r = store.db
        .prepare(
          `SELECT json_extract(body,'$.owner') AS owner,
        json_extract(body,'$.actorScope') AS access,json_extract(body,'$.delegate') AS delegate,
        json_extract(body,'$.service') AS service,json_extract(body,'$.tool') AS tool
        FROM operations WHERE team=? AND id=?`,
        )
        .get(team.id, id)
      if (!r) return
      const own = r.owner === me.id && r.access === fingerprint([me.id, me.access, me.role])
      const review =
        r.owner !== me.id &&
        r.delegate !== me.id &&
        eligibleForTool(team, me, { service: String(r.service), cap: String(r.tool) })
      operations.set(id, own || review)
    }
    return operations.get(id)
  }
  function jobFor(id: string) {
    if (!jobs.has(id)) {
      const row = store.db
        .prepare(
          `SELECT j.body,json_extract(c.body,'$.access') AS access
      FROM jobs j LEFT JOIN conversations c ON c.team=j.team AND c.id=j.session AND c.user=j.user
      WHERE j.team=? AND j.id=?`,
        )
        .get(team.id, id)
      // The business resolver also checks nested evidence, permission stamps,
      // delegated resources and step-specific grants. Cache only its decision.
      const job: WorkItem | undefined = row ? JSON.parse(String(row.body)) : undefined
      jobs.set(
        id,
        job
          ? {
              owner: job.owner,
              agent: job.agent,
              assignment: job.assignment,
              sources: jobSourcesVisible(team, job, me.id),
              access: row?.access ? String(row.access) : undefined,
            }
          : undefined,
      )
    }
    return jobs.get(id)
  }
  function caseFor(id: string) {
    if (!cases.has(id)) {
      const row = store.db
        .prepare(
          `SELECT employee,lane,json_extract(body,'$.lane') AS kind,json_extract(body,'$.postGrant') AS postGrant,
        json_extract(body,'$.delegatedUntil') AS expires FROM staffCases WHERE team=? AND id=?`,
        )
        .get(team.id, id)
      cases.set(
        id,
        row
          ? {
              staff: String(row.employee),
              scope: String(row.lane),
              lane: row.kind === 'post' ? 'post' : 'personal',
              postGrant: row.postGrant ? String(row.postGrant) : undefined,
              delegatedUntil: Number(row.expires) || undefined,
            }
          : undefined,
      )
    }
    return cases.get(id)
  }
  let gateway: boolean | undefined
  function mayReviewGateway() {
    if (manager) return true
    if (gateway === undefined) {
      const r =
        store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gatewaySpaces'").get() &&
        store.db.prepare('SELECT body FROM gatewaySpaces WHERE team=?').get(gatewayTableKey(team.id))
      const g: GatewaySpace | undefined = r ? JSON.parse(String(r.body)) : undefined
      gateway = false
      if (g && g.team === team.id && assigned(g, me, 'reviewers')) {
        try {
          const trust = gatewayTrust(team.id)
          gateway = g.boundary === (trust ? trustRevision(trust) : undefined)
        } catch {
          return false
        }
      }
    }
    return gateway
  }
  function readable(e: LogInput) {
    if (me.digital || !activeGateway(team.id, e)) return false
    if (e.source === 'gateway') return mayReviewGateway()
    if (e.source === 'billing' && !manager) return false
    if (e.source === 'billing' && e.root && !e.caseId && !e.call) {
      if (!billingRoots.has(e.root)) billingRoots.set(e.root, canReadRoot(store, team, me, e.root))
      if (!billingRoots.get(e.root)) return false
    }
    if (e.kind === 'system' && !manager) return false
    if (e.kind === 'audit' && !manager && (e.source === 'logs' || !isEditor(me.role))) return false
    const jobId = e.job || e.root
    const job = jobId ? jobFor(jobId) : undefined
    const operation = e.operation ? operationAccess(e.operation) : undefined
    const caseId = e.caseId || job?.assignment?.caseId
    const item = caseId ? caseFor(caseId) : undefined
    if (caseId && !item) return false
    if (item) {
      const employee = employees.get(item.staff)
      if (!employee || (e.staff && e.staff !== employee.id) || (e.lane && e.lane !== item.lane)) return false
      if (item.lane === 'personal') {
        if (
          item.scope !== self ||
          !visible(me, employee) ||
          (item.delegatedUntil && item.delegatedUntil <= Date.now())
        )
          return false
        if (job?.assignment && (job.assignment.by !== me.id || job.assignment.access !== self)) return false
      } else if (item.scope !== 'post' || !postVisible(me, employee, item)) return false
    } else if (operation !== undefined) {
      if (!operation || e.lane === 'personal') return false
    } else if (e.source === 'operations') return false
    else if (e.lane === 'personal' || e.staff) {
      if (e.lane === 'personal' || !manager) return false
    } else if (e.kind !== 'audit' && !manager && !(e.owner || e.actor || job?.owner)) return false
    else if (
      e.kind !== 'audit' &&
      (!canPublish(me.role) || (!!e.operation && !manager)) &&
      (job?.owner || e.owner || e.actor) !== me.id
    )
      return false
    if (job) {
      if (!job.assignment && job.access) {
        const owner = team.members.find((m) => m.id === job.owner)
        if (!owner || job.access !== fingerprint([owner.id, owner.access, owner.role])) return false
      }
      if (!job.sources && !operation) return false
    }
    for (const id of new Set([e.agent, e.parentAgent, job?.agent])) {
      if (!id) continue
      const agent = agents.get(id)
      const actor = item && item.lane === 'post' ? team.members.find((m) => m.id === item.staff) : me
      if (!agent && e.source === 'a2a' && id === e.agent) {
        if (!team.directory?.some((d) => d.external && d.id === id && (!e.version || d.v === e.version)))
          return false
        continue
      }
      if (!agent || !actor) {
        if (!manager || (!e.operation && e.kind !== 'audit')) return false
      } else if (!canUse(agent, actor)) {
        // A draft-only agent has no release ACL. Its past trials are visible to
        // the runner and authorized publishers, even for legacy versioned runs.
        const trial = !agent.releases.length || (!e.version && e.source === 'runtime')
        if (!trial || (actor.id !== e.owner && !canPublish(actor.role))) return false
      }
    }
    if (e.service && e.tool && !e.operation && e.kind !== 'audit') {
      const service = team.services.find((s) => s.id === e.service)
      if (!service?.enabled || !service.allowed.includes(e.tool)) return false
    }
    if (e.library) {
      const library = team.services.find((s) => s.id === e.library)
      if (!library) return false
      try {
        const docs = libraryScope(team, library, [me.id])
        if (e.doc && docs && !docs.includes(e.doc)) return false
        if (
          e.doc &&
          (!e.docVersion ||
            !sourcesAvailable(
              team,
              [{ library: e.library, link: library.policy?.link, doc: e.doc, version: e.docVersion }],
              [me.id],
              'history',
            ))
        )
          return false
      } catch {
        return false
      }
    }
    return true
  }
  function project(row: LogRow) {
    if (!readable(row)) return
    const j = row.job ? jobFor(row.job) : undefined
    const item = row.caseId ? caseFor(row.caseId) : undefined
    if (item) row.lane = item.lane
    const staff = row.staff || item?.staff || (j?.assignment && j.owner)
    if (staff) row.staffCode = employees.get(staff)?.code
    if (row.library && row.doc) {
      const s = team.services.find((v) => v.id === row.library)!
      const lib = s.policy?.link ? original(s).service : s
      const p = lib.policy?.policies?.find((v) => v.doc === row.doc)
      row.currentVersion = p ? effectiveEdition(p)?.v : lib.documents?.find((d) => d.id === row.doc)?.v
    }
    return row
  }
  return { readable, project }
}

export function runVisibility(store: Store, team: Space, me: Member) {
  const access = logAccess(store, team, me)
  return (r: Run) =>
    access.readable({
      kind: 'run',
      status: r.status,
      source: r.modelId === 'a2a' ? 'a2a' : 'runtime',
      actor: r.user,
      owner: r.user,
      caseId: r.staffCase,
      staff: r.staffCase ? r.user : undefined,
      lane: r.commissionedBy && !r.staffCase ? 'personal' : undefined,
      job: r.job,
      agent: r.agentId,
      version: r.v ?? undefined,
    })
}
