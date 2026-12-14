import type { Context, MiddlewareHandler } from 'hono'
import type { HttpBindings } from '@hono/node-server'
import type { Action } from '../../shared/types.ts'
import type { Store } from '../store.ts'
import type { Jobs } from '../jobs.ts'
import type { Runtime } from '../runtime.ts'
import type { Generate } from '../models.ts'
import type { Sandboxes } from '../sandbox.ts'
import type { Dispatcher } from '../dispatch.ts'
import type { EnterpriseLogin } from '../oidc.ts'
import type { Admission } from '../admission.ts'

export type RequestLog = { requestId: string; route: string; method: string; status: number; ms: number }
export type Options = {
  dev?: (req: HttpBindings['incoming'], res: HttpBindings['outgoing']) => unknown
  generate?: Generate
  sandbox?: Sandboxes
  dispatcher?: Dispatcher
  bao?: boolean
  origin?: string
  inviteOnly?: boolean
  log?: (entry: RequestLog) => void
  busy?: () => boolean
}
export type Services = {
  store: Store
  jobs: Jobs
  runtime: Runtime
  sso: EnterpriseLogin
  admission: Admission
  restore: () => Promise<void> | undefined
  options: Options
  inviteOnly: boolean
  cookieName: string
  cookieFlags: string
}
export type Web = {
  Bindings: HttpBindings
  Variables: {
    ticket: string
    login: string
    url: URL
    user: string
    peer?: Awaited<ReturnType<EnterpriseLogin['peer']>>
    input: Action
    delivered?: boolean
  }
}
export type HandlerContext = Context<Web>
export type Middleware = MiddlewareHandler<Web>
