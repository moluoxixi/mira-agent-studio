import type { Access } from '../access/public.ts'
import type { Budget } from '../budget/public.ts'
import type { Views } from '../core/public.ts'
import { Database, Failure, hash, type Actor } from '../core/public.ts'

export type RuntimeSelection = { executor: Actor; release: Views['AgentReleaseView']; id: string }

export type RuntimeJobs = {
  usage(tenant: string, execution: string): { basisId: string; jobId: string }
  refresh(tenant: string, execution: string): Promise<void>
  prompt(tenant: string, execution: string): string
  historyPrompt(tenant: string, execution: string, prior: string): string
  generate(tenant: string, execution: string, prompt: string): Promise<string>
  recheck(tenant: string, execution: string): void
  complete(tenant: string, execution: string, answer: string): void
  failed(tenant: string, execution: string, retryable: boolean): void
}

export function state(ok: boolean): asserts ok {
  if (!ok) throw new Failure(409, 'RUNTIME_STATE_CONFLICT')
}

export function current(ok: boolean): asserts ok {
  if (!ok) throw new Failure(409, 'STALE_RUNTIME_LEASE')
}

export function consumer(
  row:
    | Views['RuntimeActiveView']
    | Views['RuntimeInspectView']
    | Views['RuntimePriorIsolationView']
    | Views['RuntimeSelectView']
    | Views['RuntimeSweepView'],
) {
  return row.consumer_space == null ? null : row.consumer_space
}

export const provider = (suite: string) => (suite === 'E1' || suite === 'E2' ? 'aliyun' : 'fast')
export const engine = (suite: string) => (suite === 'E1' || suite === 'E3' ? 'codex' : 'dsh')

export class RuntimeService {
  readonly db: Database
  readonly access: Access
  readonly budget: Budget
  jobs?: RuntimeJobs

  constructor(db: Database, access: Access, budget: Budget) {
    this.db = db
    this.access = access
    this.budget = budget
  }

  protected scope(
    t: string,
    s: string,
    suite: string,
    version: number,
    timeout: number,
    reserve: number,
    idle: number,
  ) {
    // runtime-v1 denotes the pinned loopback template, channel, network, storage and Home format.
    const local = hash(
      this.access.config.installationId,
      'hono',
      t,
      s,
      suite,
      'runtime-v1',
      String(version),
      String(timeout),
      String(reserve),
      String(idle),
    )
    const profile = this.access.config.environment['MIRA_DB03_REHEARSAL_' + suite + '_SCOPE']
    if (profile === undefined) return local
    return /^[a-f0-9]{64}$/.test(profile) ? hash('runtime-profile-v1', local, profile) : ''
  }

  protected proof(scope: string, expires: number, checkNo: number) {
    return checkNo === 1
      ? hash('rehearsal-v2', scope, String(expires))
      : hash('rehearsal-v3', scope, String(expires), String(checkNo))
  }

  simulated(row: Views['RuntimeBindingsView'] | Views['RuntimeLatestView'], now = Date.now()) {
    const suite = row.suite_id
    return (
      this.access.rehearsal() &&
      row.evidence === 'simulated' &&
      row.expires_ms > now &&
      !!row.scope_hash &&
      row.provider === provider(suite) &&
      row.engine === engine(suite) &&
      row.scope_hash ===
        this.scope(
          row.tenant_id,
          row.space_id,
          suite,
          row.revision,
          row.timeout_seconds,
          row.reserve_seconds,
          row.idle_seconds,
        ) &&
      row.proof_hash === this.proof(row.scope_hash, row.expires_ms, row.check_no)
    )
  }

  published(row: Views['RuntimeBindingsView'] | Views['RuntimeLatestView']) {
    return (
      this.simulated(row) &&
      row.provider === 'fast' &&
      row.action === 'publish' &&
      row.released_check === row.check_no &&
      row.allowed_sequence != null &&
      row.sequence === row.allowed_sequence
    )
  }
}

export class RuntimePart {
  protected readonly runtime: RuntimeService

  constructor(runtime: RuntimeService) {
    this.runtime = runtime
  }

  protected get db() {
    return this.runtime.db
  }
  protected get access() {
    return this.runtime.access
  }
  protected get budget() {
    return this.runtime.budget
  }
  protected get jobs() {
    return this.runtime.jobs
  }
}
