import type { PlatformPrincipal } from '@mira/contracts/platform'

// 换空间、权限或身份时会话对象会被替换，搜索词只在当前会话的内存里保留。
export const taskListReturn = new WeakMap<
  PlatformPrincipal,
  { query: string; filter: string; scrollTop: number }
>()

export function scheduleReason(time: string, now: number, optional = false) {
  if (!time) return optional ? '' : '请选择执行时间'
  const due = Date.parse(time)
  if (!Number.isFinite(due) || due <= now) return '请选择未来的执行时间'
  if (due > now + 365 * 86400000) return '请选择未来 365 天以内的执行时间'
  return ''
}
