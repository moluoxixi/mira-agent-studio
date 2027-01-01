import { type IntakeHistory } from '../authoring/public.ts'
import { type BudgetHistory } from '../budget/public.ts'
import { type DelegationHistory } from '../collaboration/public.ts'
import type { Actor, Views } from '../core/public.ts'
import { type OrderHistory } from '../enterprise/public.ts'
import type { Jobs } from '../jobs/public.ts'
import { type JobHistory } from '../jobs/public.ts'
import { type KnowledgeHistory } from '../knowledge/public.ts'
import type { ModelService } from '../model/public.ts'
import { type StaffHistory } from '../staff/public.ts'

export type GovernanceJobs = Pick<Jobs, 'quality' | 'answer' | 'material'> & {
  requireJob(actor: Actor, id: string): Views['JobGetView']
}

export type GovernanceModel = Pick<ModelService, 'authorize' | 'generate'>

export type TraceSources = {
  jobs: Pick<JobHistory, 'job' | 'hasExecution' | 'toolStep'>
  budget: Pick<BudgetHistory, 'charge'>
  enterprise: Pick<OrderHistory, 'order' | 'delivered' | 'receipt' | 'billed'>
  collaboration: Pick<DelegationHistory, 'children' | 'originOwners'>
  knowledge: Pick<KnowledgeHistory, 'citations' | 'citation' | 'traceJobs'>
}

export type RecoverySources = {
  intake: Pick<IntakeHistory, 'files'>
  staff: Pick<StaffHistory, 'memory'>
  enterprise: Pick<OrderHistory, 'documents'>
  knowledge: Pick<KnowledgeHistory, 'documents'>
}
