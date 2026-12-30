import { onScopeDispose, shallowRef, watch, type WatchSource } from 'vue'
import { post, requestId, PlatformError } from '../../../../utils/request/platform.ts'
import { ui } from '../../../../composables/useUi.ts'

type Field = 'string' | 'number' | 'boolean' | 'array' | 'object'
type Kind = Field | `${Field}?`
type Value<K> = K extends `${infer T}?`
  ? Value<T> | undefined
  : K extends 'number'
    ? number
    : K extends 'string'
      ? string
      : K extends 'boolean'
        ? boolean
        : K extends 'array'
          ? unknown[]
          : Record<string, unknown>
type Schema = Record<string, Kind>
type Valid<S extends Schema> = { [K in keyof S]: Value<S[K]> }

function invalid(): never {
  throw new PlatformError(502, 'BAD_RESPONSE')
}

export function checked<const S extends Schema>(payload: unknown, schema: S): Valid<S> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return invalid()
  const data = payload as Record<string, unknown>
  const result: Record<string, unknown> = {}
  for (const [key, kind] of Object.entries(schema)) {
    const value = data[key]
    if (kind.endsWith('?') && value == null) continue
    const type = kind.replace('?', '')
    if (
      type === 'array'
        ? !Array.isArray(value)
        : type === 'object'
          ? !value || typeof value !== 'object' || Array.isArray(value)
          : typeof value !== type || (type === 'number' && !Number.isSafeInteger(value))
    )
      return invalid()
    result[key] = value
  }
  return result as Valid<S>
}

export function rows<const S extends Schema>(items: unknown[], shape: S) {
  return items.map((item) => checked(item, shape))
}

export function endpoint<const S extends Schema>(path: string, shape: S) {
  return async (input: object = {}, signal?: AbortSignal) => checked(await post(path, input, signal), shape)
}

export function submissionRejected(error: unknown) {
  return (
    error instanceof PlatformError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.code !== 'BAD_RESPONSE' &&
    error.code !== 'DELIVERY_UNKNOWN'
  )
}

// Once a reply is uncertain, keep the original fields and use only the read-only receipt route.
export function useReceipt<T extends object, R>(
  operation: (fields: T, id: string, lookup: boolean) => Promise<R>,
) {
  const pending = shallowRef<{ fields: T; requestId: string }>()
  onScopeDispose(() => {
    pending.value = undefined
  })
  async function execute(fields?: T) {
    const prior = pending.value
    if (prior && fields) throw new Error('请先按原操作号核对结果。')
    const body = prior ?? (fields && { fields, requestId: requestId() })
    if (!body) return invalid()
    pending.value = body
    try {
      const result = await operation(body.fields, body.requestId, !!prior)
      pending.value = undefined
      return result
    } catch (error) {
      if (!prior && submissionRejected(error)) pending.value = undefined
      throw error
    }
  }
  return { pending, execute }
}

// A deliberate retry after a lost reply uses the original id. Nothing is resubmitted on its own.
export function useSubmission() {
  const pending = new Map<unknown, Map<string, string>>()
  onScopeDispose(() => pending.clear())
  return async function submit<T>(operation: (body: object) => Promise<T>, fields: object = {}): Promise<T> {
    const fingerprint = JSON.stringify(fields)
    const requests = pending.get(operation) ?? new Map<string, string>()
    pending.set(operation, requests)
    const id = requests.get(fingerprint) ?? requestId()
    requests.set(fingerprint, id)
    try {
      const result = await operation({ ...fields, requestId: id })
      requests.delete(fingerprint)
      return result
    } catch (error) {
      if (submissionRejected(error)) requests.delete(fingerprint)
      throw error
    }
  }
}

export function protectChanges(changed: WatchSource<boolean>) {
  watch(changed, (value) => {
    ui.dirty = value
  })
  onScopeDispose(() => {
    ui.dirty = false
  })
}

const dateTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
export function moment(ms: number) {
  return dateTime.format(ms)
}
export const pendingReason = '正在处理，请等本次操作完成后再继续。'
export const categories: Record<string, string> = {
  'job.unknown': '任务结果待核实',
  'job.enterprise_pending': '等待企业回执',
  'budget.limit': '预算超限',
  'budget.threshold': '预算达到预警线',
  'budget.unpriced': '缺少有效价格',
  'budget.overrun': '实际费用超过预留金额',
  'meter.pending': '计量回执待核实',
  'log.gap': '事件记录有缺口',
}
