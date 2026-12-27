import { Database, Failure, hash, type Db03Actor, type Row } from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { Db03Budget } from '../budget/public.ts'

export type RuntimeSelection = { executor: Db03Actor; release: Row; id: string }

export type RuntimeJobs = {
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

export function consumer(row: Row) {
  return row.fields.consumer_space == null ? null : row.text('consumer_space')
}

export const provider = (suite: string) => (suite === 'E1' || suite === 'E2' ? 'aliyun' : 'fast')
export const engine = (suite: string) => (suite === 'E1' || suite === 'E3' ? 'codex' : 'dsh')

export class RuntimeService {
  readonly db: Database
  readonly access: Db03Access
  readonly budget: Db03Budget
  jobs?: RuntimeJobs

  constructor(db: Database, access: Db03Access, budget: Db03Budget) {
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

  simulated(row: Row, now = Date.now()) {
    const suite = row.text('suite_id')
    return (
      this.access.rehearsal() &&
      row.text('evidence') === 'simulated' &&
      row.number('expires_ms') > now &&
      !!row.text('scope_hash') &&
      row.text('provider') === provider(suite) &&
      row.text('engine') === engine(suite) &&
      row.text('scope_hash') ===
        this.scope(
          row.text('tenant_id'),
          row.text('space_id'),
          suite,
          row.number('revision'),
          row.number('timeout_seconds'),
          row.number('reserve_seconds'),
          row.number('idle_seconds'),
        ) &&
      row.text('proof_hash') ===
        this.proof(row.text('scope_hash'), row.number('expires_ms'), row.number('check_no'))
    )
  }

  published(row: Row) {
    return (
      this.simulated(row) &&
      row.text('provider') === 'fast' &&
      row.fields.action === 'publish' &&
      row.number('released_check') === row.number('check_no') &&
      row.fields.allowed_sequence != null &&
      row.number('sequence') === row.number('allowed_sequence')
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
