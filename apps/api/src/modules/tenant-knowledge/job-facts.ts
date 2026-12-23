import { randomUUID } from 'node:crypto'
import { type Actor, type Deployment, hash, requireThat } from './access.ts'
import type { PlatformDatabase } from './database.ts'
import type { EnvironmentsService, EnvironmentPath } from './environments.ts'
import type { TenantKnowledge } from './knowledge.ts'

type Row = Record<string, unknown>
type Path = EnvironmentPath & {
  declaration: string
  suite: string
  release: string
  knowledge: boolean
  spec: string
}
export const scope = (u: Actor): [string, string] => [u.tenant, u.team]
export const valid = (ok: unknown) => requireThat(ok, 'RECONFIRM_REQUIRED')

function digest(p: Path) {
  const b = p.binding
  return hash(
    p.pathId,
    p.parentPath ?? '',
    p.linkId ?? '',
    b.agentId,
    String(b.agentVersion),
    b.environmentId,
    String(b.environmentVersion),
    b.suiteId,
    b.suiteVersion,
    p.declaration,
    p.suite,
    p.release,
    String(p.knowledge),
  )
}

// Methods run inside the caller's authority transaction. No network I/O here.
export class JobFacts {
  readonly db: PlatformDatabase
  readonly config: Deployment
  readonly environments: EnvironmentsService
  readonly knowledge: TenantKnowledge
  constructor(
    config: Deployment,
    db: PlatformDatabase,
    environments: EnvironmentsService,
    knowledge: TenantKnowledge,
  ) {
    this.db = db
    this.config = config
    this.environments = environments
    this.knowledge = knowledge
  }
  put(u: Actor, schema: string, payload: object) {
    const key = randomUUID(),
      now = Date.now()
    const sealed = this.config.seal({ ...u, actor: '@jobs:' + schema }, key, payload)
    this.db.run(
      'cvPut',
      ...scope(u),
      key,
      schema,
      sealed.digest,
      sealed.size,
      this.config.keyName,
      sealed.blob,
      now,
      now,
    )
    return key
  }
  read(u: Actor, key: string, schema: string): Row {
    const row = this.db.get('cvRead', ...scope(u), key, schema)
    requireThat(
      row?.cipher_body instanceof Uint8Array && typeof row.digest === 'string',
      'CAPABILITY_UNAVAILABLE',
    )
    const data = this.config.open({ ...u, actor: '@jobs:' + schema }, key, row.cipher_body, row.digest)
    requireThat(data && typeof data === 'object' && !Array.isArray(data), 'CAPABILITY_UNAVAILABLE')
    return data as Row
  }
  request(u: Actor, jobId: string) {
    return this.read(u, String(this.job(u, jobId).request_body), 'job.submission')
  }
  job(u: Actor, jobId: string) {
    const row = this.db.get('cvJob', ...scope(u), jobId)
    requireThat(row, 'NOT_VISIBLE')
    return row
  }
  event(u: Actor, jobId: string, attempt: number, eventType: string, payload: object) {
    const seq = Number(this.job(u, jobId).next_seq),
      now = Date.now()
    const detail = this.put(u, 'job.event', payload)
    this.db.run('cvEvent', ...scope(u), jobId, seq, attempt, randomUUID(), eventType, detail, now)
    valid(this.db.run('cvSeq', now, ...scope(u), jobId, seq) === 1)
    return seq
  }
  resolve(u: Actor, agentId: string, agentVersion: number) {
    const paths: Path[] = this.environments.resolvePaths(u, agentId, agentVersion).map((p) => {
      const row = this.db.get('cvSuite', ...scope(u), p.binding.agentId, p.binding.agentVersion)
      requireThat(row, 'NOT_VISIBLE')
      return {
        ...p,
        declaration: String(row.declaration_hash),
        suite: String(row.suite_hash),
        release: String(row.release_hash),
        knowledge: row.use_kb === 1,
        spec: String(row.spec),
      }
    })
    requireThat(paths.length && paths[0].pathId === 'root', 'CAPABILITY_UNAVAILABLE')
    let knowledgeRevision = 0
    if (paths.some((p) => p.knowledge)) {
      requireThat(u.read, 'FORBIDDEN')
      const b = this.db.current(u.tenant)
      requireThat(b && this.knowledge.readyBinding(u), 'CAPABILITY_UNAVAILABLE')
      knowledgeRevision = b.rev
    }
    const auth = this.db.get('authorized', ...scope(u), u.actor, hash(u.tenant, u.actor))
    requireThat(auth, 'FORBIDDEN')
    return {
      paths,
      knowledgeRevision,
      auth: Number(auth.access_rev),
      fingerprint: hash('bindings-v1', ...paths.map(digest)),
    }
  }
  persist(u: Actor, session: string, plan: ReturnType<JobFacts['resolve']>) {
    for (const p of plan.paths) {
      const b = p.binding
      this.db.run(
        'cvPath',
        ...scope(u),
        session,
        p.pathId,
        p.parentPath,
        p.linkId,
        b.agentId,
        b.agentVersion,
        b.environmentId,
        b.environmentVersion,
        b.suiteId,
        b.suiteVersion,
        p.declaration,
        p.suite,
        plan.auth,
        Date.now(),
      )
    }
  }
  recheck(u: Actor, session: string, fingerprint: string, plan: ReturnType<JobFacts['resolve']>) {
    const rows = this.db.all('cvPaths', ...scope(u), session)
    valid(fingerprint === plan.fingerprint && rows.length === plan.paths.length)
    for (const p of plan.paths) {
      const b = p.binding,
        row = rows.find((r) => r.path_id === p.pathId)
      valid(
        row &&
          row.agent_id === b.agentId &&
          row.agent_ver === b.agentVersion &&
          row.parent_path === p.parentPath &&
          row.link_id === p.linkId &&
          row.environment_id === b.environmentId &&
          row.env_ver === b.environmentVersion &&
          row.suite_id === b.suiteId &&
          row.suite_ver === b.suiteVersion &&
          row.declaration_hash === p.declaration &&
          row.suite_hash === p.suite &&
          row.auth_rev === plan.auth,
      )
    }
  }
  verify(u: Actor, jobId: string) {
    const job = this.job(u, jobId)
    const owner = this.config.principal(...scope(u), String(job.owner_id)).identity
    const plan = this.resolve(owner, String(job.agent_id), Number(job.agent_ver))
    valid(job.session_state === 'open' && job.round_no === job.current_round && plan.auth === job.auth_rev)
    // Freeze the destination of this submission, never the whole conversation.
    if (plan.knowledgeRevision) valid(this.request(owner, jobId).knowledgeRevision === plan.knowledgeRevision)
    this.recheck(owner, String(job.session_id), String(job.binding_hash), plan)
  }
  // Only a never-claimed attempt can take this path. A live run needs release evidence first.
  finish(u: Actor, jobId: string, attempt: number, state: string, proof: string) {
    requireThat(['cancelled', 'rejected', 'error'].includes(state))
    const now = Date.now(),
      seq = this.event(u, jobId, attempt, 'closed', { state })
    valid(this.db.run('cvFinish', state, now, proof, seq, now, now, ...scope(u), jobId, attempt) === 1)
    this.close(u, jobId, attempt, state, '', now)
  }
  close(u: Actor, jobId: string, attempt: number, state: string, text: string, now: number) {
    valid(this.db.run('cvClose', now, now, ...scope(u), jobId, attempt) === 1)
    const body = this.put(u, 'job.answer', { text })
    this.db.run(
      'cvSnapshot',
      ...scope(u),
      jobId,
      attempt,
      body,
      text.length,
      hash(text),
      now,
      state === 'done' ? 'delivered' : 'blocked',
      now,
      now,
    )
    const envelope = this.put(u, 'job.notice', { jobId, attempt, state })
    const digest = this.db.get('cvRead', ...scope(u), envelope, 'job.notice')?.digest
    requireThat(typeof digest === 'string', 'CAPABILITY_UNAVAILABLE')
    this.db.run('cvOut', ...scope(u), randomUUID(), jobId, attempt, digest, envelope, now, now, now)
  }
}
