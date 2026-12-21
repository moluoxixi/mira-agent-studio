import { act } from '../../app/studio'
import type { ServiceMutation } from '@mira/contracts/mcp'
export function updateService(change: ServiceMutation, message: string) {
  return act(change, message)
}
