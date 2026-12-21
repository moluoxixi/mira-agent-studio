import {
  applyDecorators,
  createParamDecorator,
  HttpCode,
  Post,
  SetMetadata,
  type ExecutionContext,
} from '@nestjs/common'
import { check } from '@mira/runner/guards'
import type { ApiRequest, MemberCall } from './types.ts'

// Unless explicitly marked otherwise, every API route requires a signed-in
// member, a same-origin POST, a bounded JSON object and admission checks.
export type Access =
  'entry' | 'oidc' | 'architecture' | 'events' | 'upload' | 'agent' | 'card' | 'machine' | 'assets'
export const accessKey = Symbol('access')
export const impactKey = Symbol('impact')
export const AccessMode = (mode: Access) => SetMetadata(accessKey, mode)
export function ApiPost(path: string | string[], options: { impact?: boolean; access?: Access } = {}) {
  const flags = options.access ? [AccessMode(options.access)] : []
  return applyDecorators(Post(path), HttpCode(200), SetMetadata(impactKey, !!options.impact), ...flags)
}
export const Call = createParamDecorator((_data: unknown, context: ExecutionContext): MemberCall => {
  const { mira, body } = context.switchToHttp().getRequest<ApiRequest>()
  check(mira.user, '会话已失效，请刷新页面', 401)
  return { ...mira, user: mira.user, input: body }
})
