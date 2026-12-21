import type { IncomingMessage, ServerResponse } from 'node:http'
import type { FastifyRequest } from 'fastify'
import type { Action } from '@mira/domain/types'
import type { Store } from '../infrastructure/storage/store.ts'
import type { Jobs, Admission } from '../modules/jobs/public.ts'
import type { Runtime } from '../modules/runtime/public.ts'
import type { Generate } from '../modules/models/public.ts'
import type { Runner } from '@mira/runner/sandbox'
import type { Dispatcher } from '../infrastructure/queue/dispatch.ts'
import type { EnterpriseLogin } from '../modules/identity/public.ts'

export type RequestLog = { requestId: string; route: string; method: string; status: number; ms: number }
export type Options = {
  dev?: (req: IncomingMessage, res: ServerResponse) => unknown
  generate?: Generate
  sandbox?: Runner
  dispatcher?: Dispatcher
  bao?: boolean
  origin?: string
  inviteOnly?: boolean
  log?: (entry: RequestLog) => void
  busy?: () => boolean
}
export type Services = HttpConfig & {
  store: Store
  jobs: Jobs
  runtime: Runtime
}
export type HttpConfig = {
  shutdown: AbortSignal
  sso: EnterpriseLogin
  admission: Admission
  restore: () => Promise<void> | undefined
  options: Options
  inviteOnly: boolean
  cookieName: string
  cookieFlags: string
}
export const HTTP = Symbol('Mira HTTP configuration')
export type RequestState = {
  url: URL
  ticket: string
  login: string
  signal: AbortSignal
  peer?: Awaited<ReturnType<EnterpriseLogin['peer']>>
  user?: string
  delivered?: boolean
}
export type ApiRequest = FastifyRequest<{ Params: Record<string, string>; Body: Action }> & {
  mira: RequestState
}
export type MemberCall = RequestState & { user: string; input: Action }
