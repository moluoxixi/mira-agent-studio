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
