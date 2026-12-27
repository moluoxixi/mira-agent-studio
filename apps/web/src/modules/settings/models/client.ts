import { updateModels } from './api'
import { act } from '../../../composables/useWorkspace'
import type { ModelSelection, UpdateModels } from '@mira/contracts/models'

export function saveModelSelection(
  next: ModelSelection,
  previous: ModelSelection,
  onConflict: () => Promise<void>,
) {
  const update: UpdateModels = { op: updateModels, ...next, previous }
  return act(update, undefined, onConflict)
}

import { post, requestId, PlatformError } from '../../../utils/request/platform.ts'
import { modelsPath } from './api.ts'
import { readModelImpact, type ModelCatalog, type ModelKey } from './readiness.ts'
type Change = {
  id: string
  expectedRevision: number
  runId?: string
  settingsRevision?: number
  connectionId?: string
  connectionRevision?: number
  model?: string
  maxOutput?: number
  contextLimit?: number
}
export async function listModels() {
  const result = await post<ModelCatalog>(modelsPath + 'list')
  if (
    !Array.isArray(result.items) ||
    !result.items.every(
      (row) =>
        row?.id && row.model && Number.isInteger(row.version) && Number.isInteger(row.connectionRevision),
    ) ||
    !Array.isArray(result.runs) ||
    !Number.isInteger(result.settingsRevision)
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return result
}
export async function checkModel({ id, version }: ModelKey) {
  const result = await post<{ id: string; version: number; state: string }>(modelsPath + 'check', {
    id,
    version,
  })
  if (result.id !== id || result.version !== version || !result.state)
    throw new PlatformError(502, 'BAD_RESPONSE')
  return result
}
export async function modelImpact({ id, version }: ModelKey) {
  return readModelImpact(await post(modelsPath + 'impact', { id, version }))
}
export async function changeModel(
  action: 'draft' | 'probe' | 'publish' | 'enable' | 'disable' | 'setDefault',
  change: Change,
) {
  const result = await post<{ id: string; version: number; state?: string; runId?: string }>(
    modelsPath + action,
    { ...change, requestId: requestId() },
  )
  if (
    result.id !== change.id ||
    result.version !== change.expectedRevision + Number(action === 'draft') ||
    (action === 'probe' && (!result.runId || !result.state))
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return result
}
