import { AppError } from '@mira/runner/guards'
import type { Action } from '@mira/domain/types'

export function overload(): never {
  throw new AppError('服务繁忙，请稍后重试', 503)
}
export function heavyRequest(path: string, input: Action) {
  const { op, method } = input
  return (
    path === '/api/run' ||
    path === '/api/authoring' ||
    path === '/api/import' ||
    (path === '/api/jobs' && ['send', 'retry', 'resume'].includes(op)) ||
    (path === '/api/staff' && ['create', 'run'].includes(op)) ||
    (path === '/api/quality' && ['ai', 'batch'].includes(op)) ||
    (path === '/api/platform' && op === 'selfcheck') ||
    (path === '/api/connections' && op === 'test') ||
    (path === '/api/knowledge' &&
      ['switch', 'stage', 'unstage', 'inspectIndex', 'remoteDocument', 'remoteList'].includes(op)) ||
    (path.startsWith('/api/a2a/') && ['SendMessage', 'SendStreamingMessage'].includes(method))
  )
}
