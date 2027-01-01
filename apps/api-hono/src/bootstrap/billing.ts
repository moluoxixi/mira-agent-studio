import type { BillingSources } from '../modules/budget/public.ts'
import type { BoundStatements } from '../modules/core/public.ts'
import { JobHistory } from '../modules/jobs/public.ts'
import { KnowledgeUsage } from '../modules/knowledge/public.ts'
import { ModelUsage } from '../modules/model/public.ts'
import { Funding } from '../modules/release/public.ts'
import { StaffHistory } from '../modules/staff/public.ts'

export function billing(db: BoundStatements): BillingSources {
  return {
    grants: new Funding(db),
    jobs: new JobHistory(db),
    staff: new StaffHistory(db),
    models: new ModelUsage(db),
    knowledge: new KnowledgeUsage(db),
  }
}
