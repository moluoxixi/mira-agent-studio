import { shallowRef } from 'vue'
import { isHumanSession, type PlatformPrincipal } from '@mira/contracts/platform'

export const principal = shallowRef<PlatformPrincipal | null>(null)
export const can = (permission: string) => principal.value?.permissions.includes(permission) ?? false
export const requestId = () => crypto.randomUUID()
let generation = 0
let refresh: { space: string | null | undefined; request: AbortController; result: Promise<void> } | undefined
let controller = new AbortController()

const descriptions: Record<string, string> = {
  PROFILE_MISSING: '工作台尚未配置，请联系管理员检查安装后重新连接。',
  PROFILE_INVALID: '无法识别工作台配置，请联系管理员核对安装版本后重新连接。',
  PROFILE_TIMEOUT: '检查工作台配置超时，请检查网络后重新连接。',
  PROFILE_UNAVAILABLE: '未能读取工作台配置，请检查网络和服务状态后重新连接。',
  LOGIN_SCOPE_CHANGED: '企业登录范围已更新，请重新确认后登录。',
  STALE_SCOPE: '工作空间已切换，请在当前空间重新查看。',
  UNAUTHENTICATED: '登录状态已失效，请重新登录。',
  FORBIDDEN: '没有操作权限，请核对当前账号、业务空间和授权期限。',
  NOT_VISIBLE: '当前账号无法访问，请核对空间、资源版本和授权。',
  NOT_FOUND: '未找到可用记录，请刷新后重试。',
  UNAVAILABLE: '服务暂时不可用，请稍后核对操作结果。',
  BAD_RESPONSE: '未收到完整的服务响应，请先核对操作结果。',
  SUBMISSION_CONFLICT: '此操作号已用于其他内容，请先核对原记录。',
  REVISION_CONFLICT: '内容已改变，请刷新后核对新版本。',
  RECONFIRM_REQUIRED: '当前授权或来源已变化，请刷新后核对并重新确认。',
  PRICE_UNAVAILABLE: '找不到适用的费率，请联系管理员核对单价、计量单位和有效期。',
  BUDGET_EXCEEDED: '本次所需额度超过可用余额，请核对预算或申请调整。',
  BUDGET_UNAVAILABLE: '暂时无法读取预算，请联系管理员核对账本状态。',
  BUDGET_CONFLICT: '费用记录已变化，请按原编号核对预留和结算结果。',
  SKILL_REQUIREMENTS_INCOMPLETE: '请核对技能业务依赖，处理缺项和冲突并保存确认结果后再发布。',
  SKILL_REQUIREMENTS_MISSING: '技能缺少已核准的必要数据来源，请核对字段、单位和时效后再试跑。',
  SKILL_ACTION_FORBIDDEN: '工具动作与技能禁令冲突，请移除相应工具后重试。',
  MATCH_PLAN_CHANGED: '原方案或授权已变。请恢复创建进度，核对当前稿、来源版本和费用后重新匹配。',
  MATCH_REQUIREMENTS_MISSING: '仍缺少必要能力，请恢复最近方案，补齐缺口并重新匹配后试跑。',
  CREATION_RESTRICTION: '当前选择与原稿禁令或创建来源冲突。请保留原禁令与来源，移除受限能力后重试。',
  CREATION_REVIEW_REQUIRED: '请在交付与限制中回答待确认问题，确认手动运行并保存草稿。',
  INCOMPLETE_DRAFT: '配置未完成，请补齐模型、环境和提示内容。',
  WORKSPACE_RECOVERY_REQUIRED: '上次工作区保存尚未确认，请先核对原任务或新建会话。',
  PILOT_EXISTS: '这个助手已有生效中的试点，请等试点结束后重试。',
  TEST_REQUIRED: '当前版本还缺少有效测试，请完成必过题并确认交付模式与试跑一致。',
  REVIEW_PENDING: '已有人提交同一份审核，请核对原审核编号。',
  SAMPLE_SET_CHANGED: '题集已更新，请重新读取题集并核对问题后再操作。',
  MODEL_INACTIVE: '模型已停用，请选择当前可用的模型版本。',
  ROUTE_REQUIRED: '存在不同授权或付费路径，请明确选择本次使用的版本和授权。',
  NO_ROUTE: '未找到可用投放，请核对授权、空间和有效期。',
  AGENT_LIMIT: '空间中的助手已达到上限，请联系空间管理员。',
  EXPORT_LIMIT: '导出内容超过 8 MB，请选择更早一轮导出。',
  ATTACHMENTS_REQUIRED: '这次办理包含附件，请继续完成分析后办结。',
  REVIEW_REQUIRED: '本任务含协作步骤，请继续复核与汇总后再办结。',
  REVIEW_BLOCKED: '必经复核没有通过，请核对协作结果。',
  STALE_CANDIDATE: '依赖已变化，请重新测试和提交。',
  SITE_QUERY_FAILED: '本次库存查询已失败，请重新查询。',
  DELIVERY_UNKNOWN: '尚未收到确认，请按原编号核对，避免重复办理。',
  COLLABORATION_CYCLE: '选择的助手之间存在循环委托，请调整协作关系。',
  COLLABORATION_LIMIT: '协作最多两层，每个助手最多两个直接协作者、合计四个子任务。',
  INVALID_REQUEST: '提交内容不符合要求，请检查必填项和取值。',
}

export class PlatformError extends Error {
  static uncertain(cause: unknown) {
    return cause instanceof PlatformError
      ? cause.status >= 500 || cause.code === 'DELIVERY_UNKNOWN' || cause.code === 'BAD_RESPONSE'
      : cause instanceof TypeError || cause instanceof DOMException
  }
  readonly code: string
  readonly status: number
  readonly requiresTenant?: boolean
  constructor(status: number, code: string, requiresTenant?: boolean) {
    super(
      descriptions[code] ??
        (status >= 500 ? descriptions.UNAVAILABLE : '操作未完成，请检查当前权限和记录状态。'),
    )
    this.code = code
    this.status = status
    this.requiresTenant = requiresTenant
  }
}

export function explain(error: unknown) {
  if (error instanceof PlatformError) return error.message
  if (error instanceof TypeError || error instanceof DOMException) return '连接中断，请先核对操作结果再继续。'
  if (error instanceof Error && /[\u4e00-\u9fa5]/.test(error.message)) return error.message
  return descriptions.BAD_RESPONSE
}

function cancelRefresh() {
  refresh?.request.abort()
  refresh = undefined
}

function replaceSession(value: PlatformPrincipal | null) {
  generation++
  cancelRefresh()
  controller.abort()
  controller = new AbortController()
  principal.value = value
}

export function clearPrincipal() {
  replaceSession(null)
}

async function responseObject(r: Response) {
  const payload: unknown = await r.json().catch(() => null)
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    throw new PlatformError(r.status, 'BAD_RESPONSE')
  return payload as Record<string, unknown>
}

export async function detectPlatform() {
  const signal = AbortSignal.timeout(10000)
  try {
    const res = await fetch('/api/v1/profile', { cache: 'no-store', redirect: 'error', signal })
    if (res.status === 404) throw new PlatformError(404, 'PROFILE_MISSING')
    if (res.status === 401 || res.status === 403) throw new PlatformError(res.status, 'FORBIDDEN')
    if (!res.ok) throw new PlatformError(res.status, 'PROFILE_UNAVAILABLE')
    const body = await responseObject(res)
    if (body.schemaVersion === 'DB03' && (body.backend === 'java' || body.backend === 'hono'))
      return body.schemaVersion
    throw new PlatformError(res.status, 'PROFILE_INVALID')
  } catch (error) {
    if (signal.aborted || (error instanceof DOMException && error.name === 'TimeoutError'))
      throw new PlatformError(408, 'PROFILE_TIMEOUT')
    if (error instanceof PlatformError) {
      if (error.code === 'BAD_RESPONSE') throw new PlatformError(error.status, 'PROFILE_INVALID')
      throw error
    }
    throw new PlatformError(503, 'PROFILE_UNAVAILABLE')
  }
}

export function platformHeaders(user: PlatformPrincipal | null, space = user?.space): Record<string, string> {
  const headers: Record<string, string> = {}
  if (space !== undefined) headers['X-Mira-Space'] = space ?? '@personal'
  if (user) {
    headers['X-Mira-User'] = user.actor
    headers['X-Mira-Tenant'] = user.tenant
    headers['X-Mira-Identity-Epoch'] = String(user.identityEpoch)
  }
  return headers
}

async function send<T>(
  path: string,
  body: object,
  space: string | null | undefined,
  signal?: AbortSignal,
  user = principal.value,
): Promise<T> {
  if (!/^\/api\/(?:v1\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*|jobs|run|action|oidc|logout)$/.test(path))
    throw new PlatformError(400, 'INVALID_REQUEST')
  const initial = generation
  const signals = [controller.signal, AbortSignal.timeout(120000)]
  if (signal) signals.push(signal)
  try {
    const res = await fetch(path, {
      method: 'POST',
      body: JSON.stringify(body),
      credentials: 'same-origin',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', ...platformHeaders(user, space) },
      signal: AbortSignal.any(signals),
      cache: 'no-store',
    })
    const payload = await responseObject(res)
    if (!res.ok) {
      const code = typeof payload.code === 'string' ? payload.code : 'BAD_RESPONSE'
      const hint =
        path === '/api/v1/session' && res.status === 401 && code === 'UNAUTHENTICATED'
          ? res.headers.get('X-Mira-Requires-Tenant')
          : null
      throw new PlatformError(res.status, code, hint === 'true' ? true : hint === 'false' ? false : undefined)
    }
    if (generation !== initial || signal?.aborted) throw new PlatformError(409, 'STALE_SCOPE')
    return payload as T
  } catch (error) {
    if (generation !== initial || signal?.aborted) throw new PlatformError(409, 'STALE_SCOPE')
    if (error instanceof PlatformError && error.status === 401 && principal.value) clearPrincipal()
    throw error
  }
}

export function post<T = Record<string, unknown>>(
  path: string,
  body: object = {},
  signal?: AbortSignal,
): Promise<T> {
  return send(path, body, principal.value?.space, signal)
}

// Stop old reads and streams before waiting for the issuer. Bind only this request to the previous identity.
export function endSession(path: '/api/logout' | '/api/oidc', body: object) {
  const previous = principal.value
  clearPrincipal()
  return send<Record<string, unknown>>(path, body, previous?.space, undefined, previous)
}

export async function refreshPrincipal(space = principal.value?.space) {
  if (refresh && refresh.space === space) return refresh.result
  // Periodic checks of the old space must not supersede an explicit selection.
  if (refresh && space === principal.value?.space) throw new PlatformError(409, 'STALE_SCOPE')
  refresh?.request.abort()
  const request = new AbortController()
  const result = loadPrincipal(space, request.signal).finally(() => {
    if (refresh?.request === request) refresh = undefined
  })
  refresh = { space, request, result }
  return result
}

async function loadPrincipal(space: string | null | undefined, signal: AbortSignal) {
  const value = await send<unknown>('/api/v1/session', {}, space, signal)
  if (signal.aborted) throw new PlatformError(409, 'STALE_SCOPE')
  if (!isHumanSession(value) || (space !== undefined && value.space !== space)) {
    clearPrincipal()
    throw new PlatformError(403, 'BAD_RESPONSE')
  }
  const prior = principal.value
  if (
    prior &&
    (value.actor !== prior.actor ||
      value.tenant !== prior.tenant ||
      value.identityEpoch !== prior.identityEpoch)
  ) {
    clearPrincipal()
    throw new PlatformError(401, 'UNAUTHENTICATED')
  }
  if (!prior || value.space !== prior.space || value.permissions.join() !== prior.permissions.join())
    replaceSession(value)
}

export async function switchSpace(space: string | null) {
  if (!principal.value) return
  if (principal.value.space !== space) await refreshPrincipal(space)
  else if (refresh && refresh.space !== space) cancelRefresh()
}

export function jobStream(url: string, after: number, signal: AbortSignal, stateOnly = false) {
  if (!/^\/api\/jobs\/[\w-]{1,96}\/events$/.test(url) || !Number.isSafeInteger(after) || after < 0)
    throw new PlatformError(400, 'INVALID_REQUEST')
  return frames(url, signal, {
    'Last-Event-ID': String(after),
    ...(stateOnly ? { 'X-Mira-Progress': 'state' } : {}),
  })
}

export function trialStream(url: string, body: object, signal: AbortSignal) {
  if (url !== '/api/run') throw new PlatformError(400, 'INVALID_REQUEST')
  return frames(url, signal, { 'Content-Type': 'application/json' }, body)
}

async function* frames(url: string, signal: AbortSignal, headers: Record<string, string>, body?: object) {
  const opened = generation
  const timeout = new AbortController()
  const all = AbortSignal.any([controller.signal, signal, timeout.signal])
  let idle = setTimeout(() => timeout.abort(), 15000)
  try {
    const res = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: all,
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers: { ...platformHeaders(principal.value), Accept: 'text/event-stream', ...headers },
    })
    if (opened !== generation || signal.aborted) throw new PlatformError(409, 'STALE_SCOPE')
    if (!res.ok) {
      const reply = await responseObject(res)
      if (opened === generation && res.status === 401) clearPrincipal()
      throw new PlatformError(res.status, String(reply.code ?? 'BAD_RESPONSE'))
    }
    if (!res.body || !res.headers.get('content-type')?.startsWith('text/event-stream'))
      throw new PlatformError(502, 'BAD_RESPONSE')
    const reader = res.body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true })).getReader()
    try {
      let buffer = ''
      for (;;) {
        clearTimeout(idle)
        idle = setTimeout(() => timeout.abort(), body ? 120000 : 25000)
        const { done, value } = await reader.read()
        if (done) return
        buffer += value
        const frames = buffer.split(/\r?\n\r?\n/)
        buffer = frames.pop()!
        if (buffer.length > 2_000_000) throw new PlatformError(502, 'BAD_RESPONSE')
        for (const frame of frames) {
          if (opened !== generation || all.aborted) throw new PlatformError(409, 'STALE_SCOPE')
          if (frame.length > 2_000_000) throw new PlatformError(502, 'BAD_RESPONSE')
          yield frame
        }
      }
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  } finally {
    clearTimeout(idle)
    timeout.abort()
  }
}
