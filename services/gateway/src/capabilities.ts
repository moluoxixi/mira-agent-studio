import { sign } from 'node:crypto'
import { z } from 'zod'
import { id, seconds, secret } from '../../shared/src/authority.ts'
import { discover, request, validateMcp } from './provider.ts'
import type { Config, Principal } from './config.ts'

const warehouse = z.object({
  nonce: id,
  resource: z.string(),
  tenant: id,
  gateway: id,
  issuer: z.string(),
  applications: z.array(id),
  readers: z.array(id).default([]),
  reconciler: id.optional(),
  proof: z.literal('Ed25519'),
  gatewayDpopJkt: id.optional(),
  writeReuse: z.boolean(),
  transaction: z.literal(true),
  receipt: z.literal(true),
})
export async function checkTarget(cfg: Config, p?: Principal) {
  const nonce = secret()
  const statement = Buffer.from(
    JSON.stringify({
      purpose: 'capability-check',
      aud: cfg.resource,
      tenant: cfg.tenant,
      client: cfg.downstream.id,
      issued: seconds(),
      nonce,
    }),
  ).toString('base64url')
  const signature = sign(null, Buffer.from(statement), cfg.signer).toString('base64url')
  const result = warehouse.parse(
    await request(cfg.resource + '/capabilities', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ statement, signature }),
    }),
  )
  const clients = p
    ? [p.application]
    : [
        ...cfg.applications.filter((c) => c.mode === 'portal').map((c) => c.actor),
        ...cfg.installations.map((c) => c.id),
      ]
  const recognized =
    p?.mode === 'reconcile'
      ? !!cfg.reconciler && result.reconciler === cfg.reconciler.id
      : p?.mode === 'machine'
        ? !!cfg.screen && result.readers.includes(cfg.screen.id)
        : clients.every((id) => result.applications.includes(id))
  const matched =
    result.nonce === nonce &&
    result.tenant === cfg.tenant &&
    result.gateway === cfg.downstream.id &&
    result.gatewayDpopJkt === cfg.dpop?.jkt &&
    result.issuer === cfg.issuer &&
    result.resource === cfg.resource &&
    recognized
  return {
    warehouse: matched,
    writeReuse: matched && cfg.allowWriteReuse && result.writeReuse && !!cfg.existing,
  }
}
export async function probe(cfg: Config) {
  const metadata = discover(cfg.issuer)
  const [login, mcp, target] = await Promise.all([
    metadata.then(
      () => true,
      () => false,
    ),
    metadata.then(validateMcp).then(
      () => true,
      () => false,
    ),
    checkTarget(cfg).catch(() => ({ warehouse: false, writeReuse: false })),
  ])
  return { login, mcp, ...target }
}
