export function scheduleReason(time: string, now: number, optional = false) {
  if (!time) return optional ? '' : '请选择执行时间'
  const due = Date.parse(time)
  if (!Number.isFinite(due) || due <= now) return '请选择未来的执行时间'
  if (due > now + 365 * 86400000) return '请选择未来 365 天以内的执行时间'
  return ''
}
