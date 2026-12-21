import type { JobReceipt, JobSubmission } from '../../src/jobs.ts'
import type { RunEvent } from '../../src/sessions.ts'
import type { PolicyVerification } from '../../src/policies.ts'
import type { Connector } from '../../src/connections.ts'
import type { JobEvent, Frames } from '../../src/jobs/events.ts'
import type { AgentConfig } from '../../src/agents.ts'
import type { ApiProblem } from '../../src/http.ts'
import type { ImpactPreview } from '../../src/impact.ts'

import type { EventPlanReceipt, EventPlanRequest } from '../../src/staff.ts'
type Assert<T extends true> = T
export type WireChecks = [
  Assert<EventPlanRequest['lane'] extends 'post' ? true : false>,
  Assert<Extract<keyof EventPlanRequest, 'eventKey' | 'token' | 'approvalSeal'> extends never ? true : false>,
  Assert<EventPlanReceipt extends { id: string; path: string; token: string } ? true : false>,
  Assert<JobReceipt extends { id: string; session: string } ? true : false>,
  Assert<
    Extract<
      keyof JobSubmission,
      'owner' | 'approvedBy' | 'resourceStamp' | 'approvalSeal' | 'assignment'
    > extends never
      ? true
      : false
  >,
  Assert<
    NonNullable<Extract<RunEvent, { type: 'done' }>['policyVerification']> extends PolicyVerification
      ? true
      : false
  >,
  Assert<'key' extends keyof Connector ? false : true>,
  Assert<
    Extract<keyof JobEvent, 'text' | 'answer' | 'approvalSeal' | 'resourceStamp'> extends never ? true : false
  >,
  Assert<Frames['job'] extends JobEvent ? true : false>,
  Assert<AgentConfig['services'][number] extends { id: string; caps: string[] } ? true : false>,
  Assert<NonNullable<ApiProblem['impactPreview']> extends ImpactPreview ? true : false>,
]
