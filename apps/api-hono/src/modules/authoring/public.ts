import type { Access } from '../access/public.ts'
import { type Publication } from '../content/public.ts'
import { Failure, space, type Actor, type Database, type Json, type Routes } from '../core/public.ts'
import { type Deployments } from '../release/public.ts'
import type { RuntimeControl } from '../runtime/public.ts'
import { Edit } from './edit.ts'
import { Intake, requireManifest } from './intake.ts'
import type { AuthoringEnterprise, AuthoringJobs, AuthoringModel } from './services.ts'
import { Sites } from './sites.ts'
export { IntakeHistory } from './history.ts'
export type { AuthoringEnterprise, AuthoringJobs, AuthoringModel } from './services.ts'

export class Authoring {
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
    access: Access,
    runtime: RuntimeControl,
    models: AuthoringModel,
    jobs: AuthoringJobs,
    enterprise: AuthoringEnterprise | null,
    publication: Publication,
    deployments: Deployments,
  ) {
    const installed = access.config.capabilities
    if (installed.has('intake')) this.intake = new Intake(db, access, jobs)
    if (installed.has('sites')) this.sites = new Sites(db, access, jobs, enterprise, publication, deployments)
    if (installed.has('siteedit')) {
      if (!this.sites) throw Failure.invalid()
      this.editing = new Edit(db, access, this.sites, models, runtime)
    }
  }

  handle(a: Actor, operation: string, input: Json): object | Promise<object> {
    if (a.node) throw Failure.forbidden()
    space(a)
    if (operation.startsWith('intakes.') && this.intake) return this.intake.handle(a, operation, input)
    if (operation.startsWith('sites.') && this.sites) return this.sites.handle(a, operation, input)
    if (operation.startsWith('siteedit.') && this.editing) return this.editing.handle(a, operation, input)
    throw Failure.invisible()
  }
}
