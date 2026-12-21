import { Module, type DynamicModule } from '@nestjs/common'
import { AuthoringModule } from '../modules/authoring/authoring.module.ts'
import { APP_FILTER, APP_GUARD } from '@nestjs/core'
import { Store } from '../infrastructure/storage/store.ts'
import { Jobs } from '../modules/jobs/public.ts'
import { Runtime } from '../modules/runtime/public.ts'
import { HTTP, type Services } from './types.ts'
import { ApiErrors, RequestGuard } from './boundary.ts'
import { AssetsController } from './assets.ts'
import { ProtocolsController } from '../protocols/protocols.ts'
import { JobEventsController } from '../protocols/job-events.ts'
import { ActionsModule } from '../modules/actions/actions.module.ts'
import { AgentsModule } from '../modules/agents/agents.module.ts'
import { BillingModule } from '../modules/billing/billing.module.ts'
import { CatalogModule } from '../modules/catalog/catalog.module.ts'
import { ConnectionsModule } from '../modules/connections/connections.module.ts'
import { ExecutionModule } from '../modules/execution/execution.module.ts'
import { FilesModule } from '../modules/files/files.module.ts'
import { GatewayModule } from '../modules/gateway/gateway.module.ts'
import { GovernanceModule } from '../modules/governance/governance.module.ts'
import { InboxModule } from '../modules/inbox/inbox.module.ts'
import { JobsModule } from '../modules/jobs/jobs.module.ts'
import { KnowledgeModule } from '../modules/knowledge/knowledge.module.ts'
import { LogsModule } from '../modules/logs/logs.module.ts'
import { OperationsModule } from '../modules/operations/operations.module.ts'
import { PlatformModule } from '../modules/platform/platform.module.ts'
import { QualityModule } from '../modules/quality/quality.module.ts'
import { RecoveryModule } from '../modules/recovery/recovery.module.ts'
import { RetentionModule } from '../modules/retention/retention.module.ts'
import { SessionModule } from '../modules/sessions/sessions.module.ts'
import { SkillsModule } from '../modules/skills/skills.module.ts'
import { StaffModule } from '../modules/staff/staff.module.ts'
import { VerificationModule } from '../modules/verification/verification.module.ts'
@Module({ controllers: [ProtocolsController, JobEventsController] })
class ProtocolsModule {}
@Module({
  controllers: [AssetsController],
  providers: [
    { provide: APP_GUARD, useClass: RequestGuard },
    { provide: APP_FILTER, useClass: ApiErrors },
  ],
})
export class HttpModule {
  static register({ store, jobs, runtime, ...config }: Services): DynamicModule {
    // One set of application-owned instances per server, with explicit
    // visibility per module. No global container or duplicate workers.
    const database = { provide: Store, useValue: store }
    const worker = { provide: Jobs, useValue: jobs }
    const engine = { provide: Runtime, useValue: runtime }
    const http = { provide: HTTP, useValue: config }
    return {
      module: HttpModule,
      providers: [database, http],
      imports: [
        { module: ActionsModule, providers: [database] },
        { module: AgentsModule, providers: [database, engine] },
        { module: AuthoringModule, providers: [database, engine, http] },
        { module: BillingModule, providers: [database] },
        { module: CatalogModule, providers: [database] },
        { module: ConnectionsModule, providers: [database, engine, http] },
        { module: ExecutionModule, providers: [database, engine, http] },
        { module: FilesModule, providers: [database, worker] },
        { module: GatewayModule, providers: [database] },
        { module: GovernanceModule, providers: [database, engine] },
        { module: InboxModule, providers: [database] },
        { module: JobsModule, providers: [database, worker] },
        { module: KnowledgeModule, providers: [database] },
        { module: LogsModule, providers: [database] },
        { module: OperationsModule, providers: [database] },
        { module: PlatformModule, providers: [database, http] },
        { module: QualityModule, providers: [database, engine] },
        { module: RecoveryModule, providers: [database] },
        { module: RetentionModule, providers: [database] },
        { module: SessionModule, providers: [database, http] },
        { module: SkillsModule, providers: [database] },
        { module: StaffModule, providers: [worker] },
        { module: VerificationModule, providers: [database] },
        { module: ProtocolsModule, providers: [database, worker, http] },
      ],
    }
  }
}
