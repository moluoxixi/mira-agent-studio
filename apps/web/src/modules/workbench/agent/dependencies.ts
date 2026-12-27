import type {
  DependencyStep,
  DependencyDetail,
  DependencyPage,
  DependencyReceipt,
} from '@mira/contracts/dependencies'
import { agentEndpoints } from './api.ts'
import { post, requestId } from '../../../utils/request/platform.ts'

const path = agentEndpoints.creation
const phases = new Set([
  'assigned',
  'requirement',
  'submitted',
  'returned',
  'cancelled',
  'declined',
  'accepted',
])
const safeId = (value: string) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(value)
const invalid = () => Error('原单信息不完整，请按原号重新核对。')
const valid = (row: DependencyReceipt) =>
  !!row &&
  safeId(row.dependencyId) &&
  Number.isSafeInteger(row.revision) &&
  row.revision > 0 &&
  phases.has(row.phase)
export async function dependencies(
  query: { inbox: true; afterId?: string } | { creationId: string; planId?: string; afterId?: string },
) {
  const page = await post<DependencyPage>(path + 'resume', query)
  if (
    !Array.isArray(page?.items) ||
    !page.items.every(valid) ||
    ('creationId' in query && page.creationId !== query.creationId) ||
    ('planId' in query && page.planId !== query.planId) ||
    (page.next && !safeId(page.next))
  )
    throw invalid()
  return page
}
export async function dependencyDetail(dependencyId: string) {
  const row = await post<DependencyDetail>(path + 'resume', { dependencyId })
  if (
    !valid(row) ||
    row.dependencyId !== dependencyId ||
    !row.scope ||
    !Array.isArray(row.scope.outputs) ||
    (!row.owner && !row.worker) ||
    (!row.owner && ('creationId' in row || 'requirementId' in row)) ||
    (row.result && (!row.owner || row.check !== 'confirmed' || !row.result.previewDigest))
  )
    throw invalid()
  return row
}
export async function requestDependency(step: DependencyStep, number: string = requestId()) {
  const row = await post<DependencyReceipt>(path + 'requestDependency', { ...step, requestId: number })
  if (!valid(row) || ('dependencyId' in step && row.dependencyId !== step.dependencyId)) throw invalid()
  return row
}
