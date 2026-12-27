import { Failure, space, type Database, type Db03Actor, type Json, type Routes } from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { Db03Budget } from '../budget/public.ts'
import type { Db03Runtime } from '../runtime/public.ts'
import type { AuthoringEnterprise, AuthoringJobs, AuthoringModel } from './services.ts'
import { Intake, requireManifest } from './intake.ts'
import { Sites } from './sites.ts'
import { Edit } from './edit.ts'
export type { AuthoringEnterprise, AuthoringJobs, AuthoringModel } from './services.ts'

export class Db03Authoring {
  static readonly ROUTES: Routes = {
    intakes: ['create', 'upload', 'check', 'confirm', 'list'],
    sites: ['list', 'read', 'preview', 'saveDraft', 'publish', 'review', 'withdraw', 'query'],
    siteedit: ['aiEdit', 'saveDraft', 'restoreAsDraft'],
  }
  static readonly requireManifest = requireManifest

  private readonly intake?: Intake
  private readonly sites?: Sites
  private readonly editing?: Edit

  constructor(
    db: Database,
    access: Db03Access,
    _budget: Db03Budget,
    runtime: Db03Runtime,
    models: AuthoringModel,
    jobs: AuthoringJobs,
    enterprise?: AuthoringEnterprise | null,
  ) {
    const installed = access.config.capabilities
    if (installed.has('intake')) this.intake = new Intake(db, access, jobs)
    if (installed.has('sites')) this.sites = new Sites(db, access, jobs, enterprise)
    if (installed.has('siteedit')) {
      if (!this.sites) throw Failure.invalid()
      this.editing = new Edit(db, access, this.sites, models, runtime)
    }
  }

  handle(a: Db03Actor, operation: string, input: Json): object | Promise<object> {
    if (a.node) throw Failure.forbidden()
    space(a)
    if (operation.startsWith('intakes.') && this.intake) return this.intake.handle(a, operation, input)
    if (operation.startsWith('sites.') && this.sites) return this.sites.handle(a, operation, input)
    if (operation.startsWith('siteedit.') && this.editing) return this.editing.handle(a, operation, input)
    throw Failure.invisible()
  }
}
