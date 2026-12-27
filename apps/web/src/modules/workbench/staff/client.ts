import { requestStaff } from './api'
import type { Action } from '@mira/domain/types'
import type { StaffBoard, CaseDetail } from '@mira/domain/staff'
import type {
  StaffHandover,
  StaffPerformance,
  Lane,
  EventPlanRequest,
  EventPlanReceipt,
} from '@mira/contracts/staff'

export function staffApi(teamId: string, user: string) {
  function request<T>(action: Action) {
    return requestStaff<T>({ ...action, team: teamId }, user)
  }
  return {
    save: (input: Action) => request<{ id: string }>(input),
    board: (staff: string) => request<StaffBoard>({ op: 'board', staff }),
    detail: (staff: string, id: string) => request<CaseDetail>({ op: 'detail', staff, id }),
    preview: (staff: string, manager: string) =>
      request<StaffHandover>({ op: 'handoverPreview', staff, manager }),
    performance: (staff: string, lane: Lane, days: number, download: boolean) =>
      request<StaffPerformance>({ op: 'performance', staff, lane, days, export: download }),
    eventPlan: (params: Omit<EventPlanRequest, 'team' | 'op' | 'repeat'>) =>
      request<EventPlanReceipt>({
        ...params,
        op: 'plan',
        repeat: 'event',
        team: teamId,
      } satisfies EventPlanRequest),
  }
}

import { post, requestId, PlatformError } from '../../../utils/request/platform.ts'
import { staffPath } from './api.ts'
import type { Baseline, CaseCost } from './costs.ts'
import type { CaseFile, Employee, Options, Memory } from './plan.ts'
export type HandoverPreview = {
  staffId: string
  digest: string
  cases: number
  memories: number
  plans: number
}
export type StaffCommand =
  | 'create'
  | 'pause'
  | 'resume'
  | 'retire'
  | 'hire'
  | 'handover'
  | 'assignments/bind'
  | 'assignments/revoke'
  | 'cases/open'
  | 'cases/verify'
  | 'cases/supply'
  | 'cases/continue'
  | 'cases/close'
  | 'costs/record'
  | 'plans/save'
  | 'plans/toggle'
  | 'plans/triggerOnce'
  | 'memories/save'
  | 'memories/delete'
export type StaffReply = {
  version?: number
  revision?: number
  staffId?: string
  caseId?: string
  jobId?: string
  planId?: string
  state?: string
  duplicate?: boolean
  assignmentId?: string
}
export type Commit = (op: StaffCommand, input: object, message: string) => Promise<StaffReply | undefined>
const invalid = () => new PlatformError(502, 'BAD_RESPONSE')
export async function listStaff() {
  const result = await post<{ items: Employee[] }>(staffPath + 'list')
  if (
    !Array.isArray(result.items) ||
    !result.items.every(
      (r) =>
        r?.staffId &&
        r.title &&
        Number.isInteger(r.revision) &&
        Array.isArray(r.assignments) &&
        Array.isArray(r.cases) &&
        Array.isArray(r.plans),
    )
  )
    throw invalid()
  return result.items
}
export async function staffOptions() {
  const result = await post<Options>(staffPath + 'options')
  if (![result.staffIds, result.supervisors, result.releases, result.sources].every(Array.isArray))
    throw invalid()
  return result
}
export async function handoverPreview(staffId: string, supervisor: string) {
  const item = await post<HandoverPreview>(staffPath + 'handoverPreview', { staffId, supervisor })
  if (
    item.staffId !== staffId ||
    !item.digest ||
    ![item.cases, item.memories, item.plans].every(Number.isInteger)
  )
    throw invalid()
  return item
}
export async function staffCase(caseId: string) {
  const data = await post<CaseFile>(staffPath + 'cases/read', { caseId })
  if (
    data.caseId !== caseId ||
    !data.jobId ||
    !Array.isArray(data.rounds) ||
    !Array.isArray(data.actions) ||
    !Number.isInteger(data.revision)
  )
    throw invalid()
  return data
}
export async function staffMemories(staffId: string, scope: 'staff' | 'personal') {
  const data = await post<{ items: Memory[] }>(staffPath + 'memories/list', { staffId, scope })
  if (
    !Array.isArray(data.items) ||
    !data.items.every((i) => i?.memoryId && typeof i.text === 'string' && Number.isInteger(i.revision))
  )
    throw invalid()
  return data.items
}
export async function changeStaff(op: StaffCommand, input: object) {
  const result = await post<StaffReply>(staffPath + op, { ...input, requestId: requestId() })
  if (op === 'costs/record') {
    if (!result.staffId || !Number.isSafeInteger(result.version)) throw invalid()
    return result
  }
  if (op === 'plans/triggerOnce' ? !result.planId : !Number.isInteger(result.revision)) throw invalid()
  return result
}
export async function staffBaselines(staffId: string) {
  const data = await post<{ items: Baseline[] }>(staffPath + 'costs/history', { staffId })
  if (
    !Array.isArray(data.items) ||
    data.items.some((row) => !Number.isSafeInteger(row.version) || !row.proof)
  )
    throw invalid()
  return data.items
}
export async function staffCost(caseId: string) {
  const data = await post<CaseCost>(staffPath + 'costs/report', { caseId })
  if (
    data.caseId !== caseId ||
    !data.stage ||
    ![
      data.mainE8,
      data.toolE8,
      data.collaborationE8,
      data.amountE8,
      data.pending,
      data.unpriced,
      data.rounds,
    ].every((v) => Number.isSafeInteger(v) && v >= 0)
  )
    throw invalid()
  return data
}
