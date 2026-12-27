import { act } from '../../../composables/useWorkspace'
import type { ServiceMutation } from '@mira/contracts/mcp'
export function updateService(change: ServiceMutation, message: string) {
  return act(change, message)
}

import { post } from '../../../utils/request/platform.ts'
import { catalogPath } from './api.ts'
type Catalog = {
  state: string
  toolVersion?: number
  policyVersion?: number
  tools?: { mode: string; tool: string; enabled: boolean; version: number; fields: string[] }[]
}
export async function visibleTools() {
  const result = await post<Catalog>(catalogPath)
  if (
    typeof result.state !== 'string' ||
    (result.state === 'ready' &&
      (!Array.isArray(result.tools) ||
        !result.tools.every(
          (row) =>
            row?.mode === 'user' &&
            row.enabled === true &&
            typeof row.tool === 'string' &&
            row.version === 1 &&
            Array.isArray(row.fields) &&
            row.fields.every((value) => typeof value === 'string'),
        )))
  )
    throw Error('工具清单不完整，请刷新后核对。')
  return result
}
