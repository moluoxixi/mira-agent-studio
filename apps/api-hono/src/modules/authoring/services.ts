import type { Access } from '../access/public.ts'
import type { Actor, Database, Json, Views } from '../core/public.ts'

export type AuthoringJobs = {
  startIntake(a: Actor, job: string): void
  resolveIntake(a: Actor, input: Json): { basis: Views['GrantGetView'] }
  requireJob(a: Actor, job: string): Views['JobGetView']
  intakeReport(a: Actor, job: string, input?: Json): Json
  file(a: Actor, id: string): Json
  intakeRemaining(
    a: Actor,
    route: Json,
    text: string,
    lines: Views['IntakeLinesView'][],
    slots: number,
  ): { contextRemaining: number; modelRemainingBytes: number }
  submit(a: Actor, input: Json, channel: 'intake'): Json
  answer(a: Actor, job: string): Json
}

export type Binding = { source: string; agent: string; id: string; version: number }
export type AuthoringModel = {
  authorize(a: Actor, binding: Binding, purpose: 'edit'): unknown
  generate(
    a: Actor,
    origin: string,
    purpose: 'edit',
    binding: Binding,
    prompt: string,
    recheck: () => void,
  ): Promise<string>
}

export type AuthoringEnterprise = {
  siteInventory(
    a: Actor,
    origin: string,
    sku: string,
    lookupOnly: boolean,
    recheck: () => void,
  ): Promise<Json>
}

export class AuthoringPart {
  protected readonly db: Database
  protected readonly access: Access
  protected readonly jobs: AuthoringJobs
  constructor(db: Database, access: Access, jobs: AuthoringJobs) {
    this.db = db
    this.access = access
    this.jobs = jobs
  }
}
