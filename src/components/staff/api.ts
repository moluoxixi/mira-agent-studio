import { api, attempt, team, ui, toast, state } from '../../studio'
import type { Action } from '../../../shared/types'
import { caseLabels, type CaseDetail, type CaseSummary, type EmployeeView } from '../../../shared/staff'
import { progressLabel } from '../../../shared/business'
import { jobLabel } from '../../../shared/web'

export function caseStatus(item: CaseDetail | CaseSummary) {
  if (item.status === 'working' || item.status === 'failed') {
    const last = 'outputs' in item ? item.outputs.at(-1) : undefined
    const label = last && !last.hidden && last.id === item.job && progressLabel(last)
    if (label) return label
    if (item.status === 'working' && item.jobStatus) return jobLabel[item.jobStatus]
  }
  return caseLabels[item.status]
}

export const pending = () => (ui.pending ? '正在保存，请稍候' : '')
export function stopped(e: EmployeeView) {
  if (e.status === 'retired') return '此岗位已离岗，请选择其他在岗员工'
  if (e.until && e.until <= Date.now()) return '岗位授权已到期，请管理员延长后重新上岗'
  return e.status === 'paused' ? '员工已停用，请管理员核对权限后恢复上岗' : ''
}
export const canAssign = (e: EmployeeView) =>
  stopped(e) || (!e.abilities.some((a) => a.ready) ? '请管理员分配已发布的 Agent，并核对最新版本' : '')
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
export function color(key: string) {
  return [...key].reduce((sum, s) => sum + s.charCodeAt(0), 8) % 12
}
