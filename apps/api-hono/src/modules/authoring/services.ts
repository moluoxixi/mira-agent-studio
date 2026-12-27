import type { Views } from '../core/public.ts'
import type { Database, Db03Actor, Json } from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'

export type AuthoringJobs = {
  resolveIntake(a: Db03Actor, input: Json): { basis: Views['GrantGetView'] }
  requireJob(a: Db03Actor, job: string): Views['JobGetView']
  intakeReport(a: Db03Actor, job: string, input?: Json): Json
  file(a: Db03Actor, id: string): Json
  intakeRemaining(
    a: Db03Actor,
    route: Json,
    text: string,
    lines: Views['IntakeLinesView'][],
    slots: number,
  ): { contextRemaining: number; modelRemainingBytes: number }
  submit(a: Db03Actor, input: Json, channel: 'intake'): Json
  answer(a: Db03Actor, job: string): Json
}

export type Binding = { source: string; agent: string; id: string; version: number }
export type AuthoringModel = {
  authorize(a: Db03Actor, binding: Binding, purpose: 'edit'): unknown
  generate(
    a: Db03Actor,
    origin: string,
    purpose: 'edit',
    binding: Binding,
    prompt: string,
    recheck: () => void,
  ): Promise<string>
}

export type AuthoringEnterprise = {
  siteInventory(
    a: Db03Actor,
    origin: string,
    sku: string,
    lookupOnly: boolean,
    recheck: () => void,
  ): Promise<Json>
}

export class AuthoringPart {
  protected readonly db: Database
  protected readonly access: Db03Access
  protected readonly jobs: AuthoringJobs
  constructor(db: Database, access: Db03Access, jobs: AuthoringJobs) {
    this.db = db
    this.access = access
    this.jobs = jobs
  }
}
