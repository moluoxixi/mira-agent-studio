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
