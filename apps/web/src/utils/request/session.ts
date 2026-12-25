import { onScopeDispose } from 'vue'
import { data } from '../../composables/useSession.ts'
import { createClient } from './client.ts'
import { enterpriseClient } from './enterprise.ts'
export const api = createClient(() => data.value)
export function endpoint(path: string) {
  return <T = unknown>(params?: unknown, identity?: string, signal?: AbortSignal) =>
    api<T>(path, params, identity, signal)
}
export function useEnterprise() {
  const client = enterpriseClient(() => data.value, api)
  onScopeDispose(client.close)
  return client.request
}
