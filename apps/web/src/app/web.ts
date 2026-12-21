import { receiveFile } from '../shared/files/file-transfer'
import { csvText } from '@mira/domain/downloads'
import { computed } from 'vue'
import { api, attempt, team, state, go } from './studio'
import { type Agent, liveOf } from '@mira/domain/types'

export const conversationLink = (id: string, session?: string) =>
  'chat/' + id + '/' + team.value.id + (session ? '/' + session : '')
export function openChat(id: string, session?: string) {
  go(conversationLink(id, session))
}
export function canUseAgent(a: Agent) {
  const r = liveOf(a),
    user = state.value.me.id
  return (
    !!r &&
    (state.value.role === 'member' ||
      a.owner === user ||
      (!a.revoked?.includes(user) && (r.audience === 'team' || r.members.includes(user))))
  )
}
export const online = computed(() => team.value.agents.filter(canUseAgent))
export { acceptFiles, extractFile } from '../shared/files/extract'
export async function downloadFile(kind: 'original' | 'export', input: object, visible: () => boolean) {
  const id = team.value.id,
    user = state.value.me.id
  return attempt(async () => {
    const file = await receiveFile(kind, user, { ...input, team: id })
    if (visible() && id === team.value.id && user === state.value.me.id) download(file.name, file.blob)
  })
}
export function download(name: string, value: string | Blob, type = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(value instanceof Blob ? value : new Blob([value], { type }))
  const a = document.createElement('a')
  a.download = name.replace(/[\/\\?%*:|"<>]/g, '_')
  a.href = url
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
export function csv(name: string, rows: unknown[][]) {
  download(name + '.csv', csvText(rows), 'text/csv;charset=utf-8')
}
export async function excel(name: string, rows: string[][]) {
  await attempt(async () => {
    const { workbook } = await import('../shared/files/sheet')
    download(
      name + '.xlsx',
      new Blob([workbook(rows)], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
    )
  })
}
export { tableData } from '@mira/domain/downloads'
export function dateInput(time: number) {
  const d = new Date(time)
  return new Date(time - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
export async function sendA2A(
  teamId: string,
  agent: string,
  text: string,
  contextId?: string,
  messageId: string = crypto.randomUUID(),
): Promise<import('@mira/contracts/jobs').JobReceipt> {
  const res = await api('a2a/' + teamId + '/' + agent, {
    jsonrpc: '2.0',
    id: crypto.randomUUID(),
    method: 'SendMessage',
    params: {
      message: { messageId, contextId, role: 'ROLE_USER', parts: [{ text }] },
      configuration: { returnImmediately: true, acceptedOutputModes: ['text/plain'] },
    },
  })
  if (res.error) throw Error(res.error.message)
  const task = res.result?.task
  if (!task?.contextId || !task.id) throw Error('未收到 A2A 任务标识，请先在任务中心核对')
  return { id: task.id, session: task.contextId }
}
