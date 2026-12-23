import { readFileSync } from 'node:fs'
import { createPrivateKey } from 'node:crypto'
import { z } from 'zod'
import { id, baseUrl, url, key, ensure, sha } from '../../shared/src/authority.ts'

export const actions = ['stock.read', 'stock.submit', 'stock.receipt', 'stock.cancel'] as const
export type Action = (typeof actions)[number]
export const modes = ['portal', 'machine', 'user', 'position', 'delegated', 'reconcile'] as const
export type Mode = (typeof modes)[number]
export const writes = (a: Action) => a === 'stock.submit' || a === 'stock.cancel'
const access = z.strictObject({ id, secret: key })
const rights = z
  .array(z.enum(actions))
  .min(1)
  .refine((a) => new Set(a).size === a.length)
const app = z
  .strictObject({
    id,
    name: z.string(),
    redirect: url.optional(),
    mode: z.enum(['portal', 'machine']),
    intentKey: z.string().optional(),
    actor: id,
    actions: rights,
  })
  .refine((a) =>
    a.mode === 'portal'
      ? !!(a.redirect && (!a.actions.some(writes) || a.intentKey))
      : a.actions.every((s) => s === 'stock.read'),
  )
export const installation = z.strictObject({
  id,
  origin: baseUrl,
  secret: key,
  callbackSecret: key,
  actions: rights,
  admins: z.array(id),
  notify: z.boolean().default(false),
  modes: z.array(z.enum(['user', 'position', 'delegated'])).default(['user']),
})
export const packages = ['oauth', 'existing', 'exchange', 'enterprise', 'machine'] as const
const bundle = [
  'adapters.ts',
  'credentials.ts',
  'first-use.ts',
  'provider.ts',
  'interactions.ts',
  'rotation.ts',
].map((file) => sha(readFileSync(new URL(file, import.meta.url), 'utf8')))
export const packageHash = (name: string) => sha(JSON.stringify(['mira-credential', 1, name, ...bundle]))
// Version both members together. The narrow projection still uses the
// same downstream stock.read scope and exactly the same SKU validation.
export const stockReadGroup = 'stock_lookup@1+stock_availability@1'
export const policy = z.strictObject({
  readGroup: z.literal(stockReadGroup).optional(),
  refreshSeconds: z.int().min(10).max(300).optional(),
  mode: z.enum(modes),
  action: z.enum(actions),
  adapter: z.enum(packages),
  digest: key,
  cache: z.int().min(0).max(300),
  merge: z.boolean(),
  writeReuse: z.boolean().default(false),
  enabled: z.boolean().default(true),
})
export type Policy = z.infer<typeof policy>
const source = z.strictObject({ url, client: access })
const settings = z.strictObject({
  origin: baseUrl,
  issuer: baseUrl,
  tenant: id,
  resource: url,
  folder: z.string(),
  guard: z.string(),
  key,
  transferKeys: z
    .tuple([z.strictObject({ id, publicKey: z.string() }), z.strictObject({ id, publicKey: z.string() })])
    .optional(),
  signer: z.string(),
  downstream: access,
  dpop: z.strictObject({ privateKey: z.string(), jkt: key }).optional(),
  login: access,
  screen: access.optional(),
  reconciler: access.optional(),
  remoteStock: z.strictObject({ origin: baseUrl, caller: access, service: id, callbackKey: key }).optional(),
  applications: z.array(app),
  subjects: z.array(z.strictObject({ sub: id, actor: id })),
  installations: z.array(installation),
  enterprise: source.optional(),
  exchange: source.optional(),
  existing: source.optional(),
  allowWriteReuse: z.boolean().default(false),
  policy: z.array(policy).optional(),
  quota: z.int().positive().default(10000),
  maxPropagationSeconds: z.int().min(1).max(15).default(5),
  reconcileKey: key.optional(),
  eventsKey: key.optional(),
  receiptKey: key.optional(),
  sharedVault: z.strictObject({ path: z.string(), key, rotateReads: z.literal(true).optional() }).optional(),
})
export type Config = z.infer<typeof settings>
export function rules(cfg: Config) {
  const list: Policy[] = []
  const add = (mode: Mode, action: Action) => {
    if (list.some((r) => r.mode === mode && r.action === action)) return
    const assigned = mode === 'position' || mode === 'delegated'
    if (assigned && action !== 'stock.read') return
    const adapter = assigned ? 'enterprise' : mode === 'machine' || mode === 'reconcile' ? 'machine' : 'oauth'
    list.push({
      mode,
      action,
      adapter,
      digest: packageHash(adapter),
      cache: assigned || writes(action) ? 0 : 300,
      merge: false,
      writeReuse: false,
      enabled: true,
    })
  }
  for (const c of cfg.applications) for (const a of c.actions) add(c.mode, a)
  for (const i of cfg.installations) for (const m of i.modes) for (const a of i.actions) add(m, a)
  if (cfg.reconciler) add('reconcile', 'stock.receipt')
  return list
}
export function validate(cfg: Config, raw: unknown) {
  const result = z.array(policy).parse(raw)
  const required = rules(cfg)
  ensure(
    result.length === required.length &&
      required.every((r) => result.filter((p) => p.mode === r.mode && p.action === r.action).length === 1),
    400,
    'incomplete_or_ambiguous',
  )
  for (const r of result) {
    ensure(r.digest === packageHash(r.adapter), 400, 'package_mismatch')
    if (r.refreshSeconds)
      ensure(
        cfg.sharedVault?.rotateReads &&
          !cfg.dpop &&
          r.mode === 'portal' &&
          r.action === 'stock.read' &&
          r.adapter === 'oauth' &&
          !r.merge,
        400,
        'unsupported_rotation',
      )
    if (r.readGroup)
      ensure(
        r.mode === 'portal' && r.action === 'stock.read' && r.adapter === 'oauth',
        400,
        'unsupported_read_group',
      )
    const machine = ['machine', 'reconcile'].includes(r.mode)
    ensure(
      machine === (r.adapter === 'machine') &&
        (!['position', 'delegated'].includes(r.mode) ||
          (r.action === 'stock.read' && r.adapter === 'enterprise' && !r.cache && !r.merge)),
      400,
      'mode_unsupported',
    )
    if (cfg.dpop && !machine) ensure(r.adapter === 'oauth', 400, 'binding_required')
    if (cfg.remoteStock && r.mode === 'user' && r.action === 'stock.read')
      ensure(r.adapter === 'oauth', 400, 'delegation_policy_required')
    if (r.adapter !== 'oauth' && r.adapter !== 'machine') ensure(cfg[r.adapter], 400, 'not_installed')
    if (writes(r.action)) {
      ensure(
        !r.merge &&
          (r.writeReuse ? cfg.allowWriteReuse && r.adapter === 'existing' && r.cache > 0 : r.cache === 0),
        400,
        'transaction_required',
      )
    } else ensure(!r.writeReuse)
  }
  return result
}
export function config(raw: unknown) {
  const c = settings.parse(raw)
  ensure(!c.sharedVault?.rotateReads || !c.dpop, 400, 'unsupported_rotation')
  const ids = [...c.applications, ...c.installations].map((a) => a.id)
  for (const i of c.installations) {
    ensure(
      i.modes.length > 0 &&
        new Set(i.modes).size === i.modes.length &&
        (i.modes.every((m) => m === 'user') || (i.actions.includes('stock.read') && c.enterprise)),
      400,
      'mode_unsupported',
    )
  }
  if (c.remoteStock) {
    const remote = c.remoteStock
    const reserved = [...ids, c.downstream.id, c.login.id, c.screen?.id, c.reconciler?.id]
    ensure(
      ![c.origin, c.issuer, new URL(c.resource).origin, ...c.installations.map((x) => x.origin)].includes(
        remote.origin,
      ) &&
        !reserved.includes(remote.caller.id) &&
        !reserved.includes(remote.service) &&
        remote.caller.id !== remote.service &&
        remote.caller.secret !== remote.callbackKey &&
        ![
          c.downstream.secret,
          c.login.secret,
          c.screen?.secret,
          c.reconciler?.secret,
          ...c.installations.flatMap((x) => [x.secret, x.callbackSecret]),
        ].some((value) => value === remote.callbackKey || value === remote.caller.secret),
      400,
      'ambiguous_service',
    )
  }
  ensure(new Set(ids).size === ids.length && new Set(c.subjects.map((s) => s.sub)).size === c.subjects.length)
  ensure(
    new Set(c.applications.map((a) => a.actor)).size === c.applications.length,
    400,
    'ambiguous_application',
  )
  ensure(createPrivateKey(c.signer).asymmetricKeyType === 'ed25519')
  ensure(!c.applications.some((a) => a.mode === 'machine') || c.screen)
  validate(c, c.policy ?? rules(c))
  return c
}
export type Principal = {
  channel: 'internal' | 'external' | 'reconcile'
  mode: Mode
  duty?: { assignment: string; position: string; team: string; sku: string; mode: 'position' | 'delegated' }
  actor: string
  application: string
  client: string
  authority: string
  issuedAt?: number
  authorityRevision?: number
  chain: string
  actions: Action[]
  redirect: string
  display: string
  interactive: boolean
  check: () => Promise<void>
  dispatch?: (operationId: string | undefined, epoch: string, revision: number) => Promise<number>
}
export const item = z.strictObject({ sku: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,31}$/) })
export const submit = item.extend({ quantity: z.int().min(1).max(20) })
export const lookup = z.union([
  z.strictObject({ operationId: id }),
  z.strictObject({ lookupBy: z.literal('businessKey'), businessKey: id, businessHash: key }),
])
export const cancel = z.strictObject({ original: id })
export const tools = [
  { name: 'stock_lookup', action: 'stock.read', label: '查询库存', schema: item },
  { name: 'submit_outbound', action: 'stock.submit', label: '申请出库', schema: submit },
  { name: 'get_outbound', action: 'stock.receipt', label: '查询出库回执', schema: lookup },
  { name: 'cancel_outbound', action: 'stock.cancel', label: '撤销出库申请', schema: cancel },
] as const
export type Arguments = Record<string, string | number>
export const businessHash = (action: Action, args: Arguments) =>
  sha(
    JSON.stringify([
      'v1',
      'warehouse',
      action,
      ...(action === 'stock.submit' ? [args.sku, args.quantity] : [args.original]),
    ]),
  )
export function owner(cfg: Config, p: Pick<Principal, 'channel' | 'application' | 'actor'>) {
  return sha(JSON.stringify([cfg.tenant, p.channel, p.application, p.actor]))
}
export function domain(cfg: Config, p: Principal, r: Policy, version: number) {
  return sha(
    JSON.stringify([
      cfg.tenant,
      cfg.origin,
      cfg.issuer,
      cfg.resource,
      cfg.downstream.id,
      p.channel,
      p.mode,
      p.client,
      p.application,
      p.actor,
      p.authority,
      p.chain,
      p.redirect,
      ...(cfg.dpop ? [cfg.dpop.jkt] : []),
      version,
      r,
    ]),
  )
}
