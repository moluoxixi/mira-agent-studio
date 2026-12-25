import { api } from '../../../utils/request/session'
import { sendPath } from './api'
export async function sendA2A(
  teamId: string,
  agent: string,
  text: string,
  contextId?: string,
  messageId: string = crypto.randomUUID(),
): Promise<import('@mira/contracts/jobs').JobReceipt> {
  const res = await api(sendPath(teamId, agent), {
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
