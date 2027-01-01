import { createHmac, timingSafeEqual } from 'node:crypto'
import {
  Database,
  Failure,
  asObject,
  envName,
  hash,
  id,
  parseObject,
  positive,
  sha256,
  string,
  text,
  type ControlConfig,
  type Json,
} from '../core/public.ts'
import { AccessStore } from './store.generated.ts'

type Domain = 'identity' | 'space' | 'a2a'
type Channel = { epoch: number; source: string; audience: string; key: string }
export type DeliveryProof = {
  input: Json
  tenant: string
  source: string
  audience: string
  epoch: number
  nonce: string
  digest: string
  eventId: string
}

export async function readBytes(body: ReadableStream<Uint8Array> | null, max: number) {
  if (!body) throw Failure.invalid()
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if ((length += value.length) > max) {
        await reader.cancel()
        throw Failure.invalid()
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks, length)
  } finally {
    reader.releaseLock()
  }
}
export function time(input: Json, key: string) {
  const value = string(input, key)
  const ms = Date.parse(value)
  if (
    !Number.isSafeInteger(ms) ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3}0{0,6})?Z$/.test(value) ||
    new Date(ms).toISOString().slice(0, 19) !== value.slice(0, 19)
  )
    throw Failure.invalid()
  return ms
}

export class Delivery {
  private readonly channels = new Map<string, Channel>()
  constructor(config: ControlConfig) {
    const keys = new Set<string>()
    for (const tenant of config.tenants) {
      const name = id(tenant, 'tenant')
      for (const domain of ['identity', 'space', 'a2a']) {
        if (!Object.hasOwn(tenant, domain + 'Events')) continue
        if (
          (domain === 'space' && !config.capabilities.has('sp1')) ||
          (domain === 'a2a' && !config.capabilities.has('a2a'))
        )
          throw Failure.invalid()
        const options = asObject(tenant[domain + 'Events'])
        const key = config.environment[envName(options, 'keyEnv')]
        if (!key || !/^[!-~]{32,}$/.test(key) || keys.has(hash(key))) throw Failure.invalid()
        keys.add(hash(key))
        const source = text(options, 'source', 512),
          epoch = positive(options, 'epoch')
        if (domain === 'identity' && tenant.oidc) {
          const oidc = asObject(tenant.oidc)
          if (source !== oidc.issuer || epoch !== (oidc.epoch ?? 1)) throw Failure.invalid()
        }
        this.channels.set(domain + ':' + name, { source, epoch, key, audience: id(options, 'audience') })
      }
    }
  }
  async authenticate(request: Request, domain: Domain): Promise<DeliveryProof> {
    const url = new URL(request.url)
    const headers = request.headers
    const get = (name: string) => headers.get('x-mira-' + name) ?? ''
    const tenant = get('tenant'),
      nonce = get('nonce'),
      issued = get('time'),
      signature = get('signature')
    const channel = this.channels.get(domain + ':' + tenant)
    const status = domain === 'space' && request.method === 'GET'
    if (
      !channel ||
      (!status && request.method !== 'POST') ||
      headers.has('origin') ||
      headers.has('authorization') ||
      headers.has('cookie') ||
      !/^[a-zA-Z0-9_-]{16,96}$/.test(nonce) ||
      !/^\d{13}$/.test(issued) ||
      Math.abs(Date.now() - Number(issued)) > 30000 ||
      !/^[0-9a-f]{64}$/.test(signature)
    )
      throw Failure.forbidden()
    if (!status && headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
      throw Failure.invalid()
    const raw = status ? Buffer.alloc(0) : await readBytes(request.body, 8388608)
    const digest = sha256(raw)
    const target = domain === 'space' ? [channel.audience, channel.epoch] : []
    const message = [
      domain,
      tenant,
      ...target,
      issued,
      nonce,
      request.method,
      url.pathname + url.search,
      digest,
    ].join('\n')
    const expected = createHmac('sha256', channel.key).update(message).digest()
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) throw Failure.forbidden()
    const input = status ? {} : parseObject(raw)
    return {
      input,
      tenant,
      digest,
      source: channel.source,
      audience: channel.audience,
      epoch: channel.epoch,
      eventId:
        typeof input.eventId === 'string' ? input.eventId : typeof input.id === 'string' ? input.id : nonce,
      nonce: hash(domain, tenant, nonce),
    }
  }
}
export function consume(db: Database, domain: Domain, proof: DeliveryProof) {
  if (
    new AccessStore(db).deliveryConsume({
      eventId: proof.nonce,
      action: domain + '.delivery',
      digest: proof.digest,
      occurredMs: Date.now(),
    }) !== 1
  )
    throw Failure.forbidden()
}
