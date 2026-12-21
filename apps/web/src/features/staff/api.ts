import { api, attempt, team, ui, toast, state } from '../../app/studio'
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
    return api<T>('staff', { ...action, team: teamId }, user)
  }
  return {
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

export async function save(x: Action, message: string) {
  if (ui.pending) return
  const id = team.value.id,
    user = state.value.me.id
  return attempt(async () => {
    const result = await api<{ id: string }>('staff', { ...x, team: id }, user)
    if (team.value.id !== id || user !== state.value.me.id) return
    toast(message)
    return result.id
  })
}
