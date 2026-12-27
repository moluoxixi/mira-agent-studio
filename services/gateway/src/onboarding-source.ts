import { z } from 'zod'
import { ensure, id, key, sha, url } from '../../shared/src/authority.ts'

const unique = (values: string[]) => new Set(values).size === values.length
export const fieldName = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,47}$/)
  .refine(
    (value) =>
      !/^(constructor|prototype|secret|password|access_?token|refresh_?token|api_?key|authorization|cookie)$/i.test(
        value,
      ),
  )
export const toolName = z.string().regex(/^[a-z][a-z0-9_]{1,55}$/)
export const serviceName = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{1,47}$/)
  .refine((value) => value !== 'stock' && value !== 'procurement')
export const operationPath = z.string().regex(/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+){0,7}$/)
const parameters = z
  .array(
    z.strictObject({
      name: fieldName,
      choices: z.array(id).min(1).max(24).refine(unique),
    }),
  )
  .min(1)
  .max(12)
const field = z.strictObject({ name: fieldName, type: z.enum(['string', 'integer', 'boolean']) })
const label = z
  .string()
  .trim()
  .min(1)
  .max(96)
  .regex(/^[^\u0000-\u001f\u007f]+$/u)
const business = z.strictObject({
  object: label,
  grain: label,
  vocabularyRevision: z.int().positive(),
  ageSeconds: z.int().nonnegative(),
  count: z.int().positive().max(100000),
  pageSize: z.int().positive().max(100),
  complete: z.boolean(),
  costE8: z.int().nonnegative().max(1000000000),
  basis: label.optional(),
  outputs: z
    .array(z.strictObject({ name: fieldName, meaning: label, unit: label }))
    .min(1)
    .max(24),
  productId: id.optional(),
  conversions: z
    .array(
      z.strictObject({
        field: fieldName,
        productId: id,
        from: label,
        to: label,
        approvalId: id,
        revision: z.int().positive(),
        numerator: z.int().positive(),
        denominator: z.int().positive(),
      }),
    )
    .min(1)
    .max(24)
    .optional(),
})
const operation = z.strictObject({
  id,
  revision: z.int().positive(),
  method: z.enum(['GET', 'POST']),
  path: operationPath,
  title: z.string().trim().min(2).max(100),
  evidence: id,
  adapter: id,
  effect: z.enum(['read', 'write', 'unknown']),
  action: z.enum(['stock.read', 'stock.submit']),
  business: business.optional(),
  policyRevision: z.int().positive().default(1),
  write: z
    .strictObject({
      reviews: z.int().min(1).max(2),
      intent: z.boolean(),
      enterprise: z.boolean(),
      idempotency: id,
      lookup: z.string().max(48),
      quantityLimit: z.int().positive().max(20),
      reviewers: z.array(id).max(32).refine(unique),
    })
    .optional(),
  rowKey: fieldName,
  parameters,
  output: z.array(field).min(1).max(24),
  clients: z.array(id).max(16).refine(unique),
})
// Registry records are reviewed installation inputs. Never accept a URL, credential,
// authorization grant or risk classification from the interactive onboarding editor.
export const onboardingSources = z
  .array(
    z.strictObject({
      id,
      title: z.string().trim().min(2).max(100),
      installation: id,
      space: id,
      resource: url,
      client: z.strictObject({ id, secret: key }).optional(),
      grantRevision: z.int().positive().default(1),
      binders: z.array(id).max(128).refine(unique).default([]),
      users: z.array(id).max(128).refine(unique).default([]),
      readers: z.array(id).max(128).refine(unique),
      expiresMs: z.int().positive(),
      operations: z.array(operation).min(1).max(32),
    }),
  )
  .min(1)
  .max(24)
export type Source = z.infer<typeof onboardingSources>[number]
export type Operation = Source['operations'][number]
export function checkOperationFields(op: Operation) {
  ensure(
    unique(op.parameters.map((p) => p.name)) &&
      unique(op.output.map((f) => f.name)) &&
      op.parameters.some((p) => p.name === op.rowKey) &&
      (op.effect !== 'read' || op.output.some((f) => f.name === op.rowKey && f.type === 'string')),
  )
  if (op.business) {
    const b = op.business
    ensure(
      op.effect === 'read' &&
        unique(b.outputs.map((f) => f.name)) &&
        b.outputs.every((o) => op.output.some((f) => f.name === o.name)),
    )
    ensure(
      !b.conversions ||
        b.conversions.every(
          (c) =>
            b.productId === c.productId &&
            b.outputs.some((o) => o.name === c.field && o.unit === c.from) &&
            c.from !== c.to,
        ),
    )
  }
}

export function routeHash(source: Source, op: Operation) {
  return sha(
    JSON.stringify([
      source.id,
      source.installation,
      source.space,
      source.resource,
      source.client?.id,
      source.expiresMs,
      source.readers,
      source.binders,
      source.users,
      source.grantRevision,
      op,
    ]),
  )
}
