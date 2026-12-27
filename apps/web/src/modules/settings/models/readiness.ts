export type ModelKey = { id: string; version: number }
type Dependency =
  'releases' | 'deployments' | 'candidates' | 'pilots' | 'plans' | 'jobs' | 'waiting' | 'heldE8'
type ModelImpact = {
  items: { purpose: string; state: string; calls: number }[]
  dependencies: { pending: number } & Partial<Record<Dependency, number>>
}
export function readModelImpact(value: unknown) {
  const result = value as ModelImpact
  const d = result?.dependencies
  const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
  if (
    !d ||
    !count(d.pending) ||
    !Object.values(d).every(count) ||
    (d.waiting ?? 0) > (d.jobs ?? 0) ||
    (d.pilots ?? 0) > (d.deployments ?? 0) ||
    !Array.isArray(result.items) ||
    result.items.some((row) => !row || !row.purpose || !row.state || !count(row.calls))
  )
    throw Error('影响范围不完整，请刷新后重新核对')
  return result
}
export type Run = ModelKey & { runId: string; state: string; createdMs: number }
export type ModelVersion = ModelKey & {
  connectionId: string
  connectionRevision: number
  model: string
  maxOutput: number
  contextLimit: number
  state: string
  runId?: string
}
export type ModelCatalog = {
  items: ModelVersion[]
  defaultModel: ModelKey | null
  runs: Run[]
  settingsRevision: number
}
export function sameVersion(a: ModelKey, b?: ModelKey | null) {
  return a.id === b?.id && a.version === b.version
}
export function latestRun(row: ModelKey, runs: Run[]) {
  return runs.filter((item) => sameVersion(item, row)).sort((a, b) => b.createdMs - a.createdMs)[0]
}
export function evidence(row: ModelKey, runs: Run[]) {
  const result = latestRun(row, runs)
  return result?.state === 'verified' ? result : undefined
}
export function draftIssue(id: string, model: string, context: number, limit: number) {
  if (!/^[A-Za-z0-9_-]{1,96}$/.test(id)) return '请用字母、数字、短横线或下划线填写模型编号'
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(model) || model.includes('..'))
    return '请填写供应商提供的模型标识'
  if (!Number.isInteger(context) || context < 128 || context > 1048576)
    return '上下文长度须为 128 到 1048576 之间的整数'
  if (!Number.isInteger(limit) || limit < 1 || limit > 32768 || limit >= context)
    return '输出上限须为 1 到 32768 的整数，且小于上下文长度'
  return ''
}
