import type { RuntimeGrant } from '@mira/contracts/execution'
import { createHmac } from 'node:crypto'
import { allow } from './guards.ts'

export const isGrantDigest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
export const invalidGrant = '执行许可已失效，请按原申请核对'

function canonical(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(canonical)
  if (data && typeof data === 'object')
    return Object.fromEntries(
      Object.entries(data)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    )
  return data
}

// Recovery may issue a cleanup-only ticket. It must never pass ordinary claim validation.
type SignedPlan = Omit<RuntimeGrant, 'signature' | 'state'> & {
  state: RuntimeGrant['state'] | 'pending' | 'releasing'
}
export function grantSignature(data: SignedPlan, workloadDigest: string) {
  allow(isGrantDigest(workloadDigest), invalidGrant)
  return createHmac('sha256', workloadDigest)
    .update(JSON.stringify(canonical(data)))
    .digest('hex')
}
