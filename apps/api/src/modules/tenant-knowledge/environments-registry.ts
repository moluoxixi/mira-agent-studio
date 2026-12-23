import { readFileSync } from 'node:fs'
import { type Actor, Failure, hash, id, parseObject, positive, requireThat, shape } from './access.ts'
import type { PlatformDatabase } from './database.ts'

const backend = 'nest'
const checkNames = ['policy', 'allocation', 'hello', 'execution', 'cleanup'] as const
const templateFields = [
  'templateId',
  'templateVersion',
  'region',
  'accountScope',
  'providerTemplate',
  'imageDigest',
  'startupRef',
]
const suiteFields = [
  'adapterVersion',
  'channel',
  'channelVersion',
  'harnessVersion',
  'protocolVersion',
  'storageBackend',
  'mountProfile',
  'recoveryVersion',
  'specRef',
]
function label(value: unknown) {
  requireThat(typeof value === 'string' && /^[A-Za-z0-9_.:/-]{1,64}$/.test(value))
  return value
}
function unique(items: string[]) {
  requireThat(new Set(items).size === items.length)
  return items
}
function choice(value: unknown, values: string[]) {
  requireThat(typeof value === 'string' && values.includes(value))
  return value
}
function digest(value: unknown) {
  requireThat(typeof value === 'string' && /^[0-9a-f]{64}$/.test(value))
  return value
}
function model(raw: unknown) {
  shape(raw, 'modelId', 'modelVersion', 'providerModel', 'contextTokens')
  const modelId = id(raw.modelId),
    modelVersion = positive(raw.modelVersion)
  const providerModel = label(raw.providerModel),
    contextTokens = positive(raw.contextTokens)
  const stamp = hash('env.model.v1', modelId, String(modelVersion), providerModel, String(contextTokens))
  return { modelId, modelVersion, providerModel, contextTokens, stamp }
}
function suite(row: unknown) {
  shape(
    row,
    'suiteId',
    'suiteVersion',
    'sandbox',
    'harness',
    'storageMode',
    ...templateFields,
    ...suiteFields,
    'check',
    'release',
  )
  const suiteId = id(row.suiteId),
    suiteVersion = label(row.suiteVersion)
  const sandbox = choice(row.sandbox, ['aliyun', 'opensandbox']),
    harness = choice(row.harness, ['codex', 'dsh'])
  const storageMode = choice(row.storageMode, ['volume', 'copy'])
  const template = ['env.template.v1', sandbox, ...templateFields.map((key) => label(row[key]))]
  digest(row.imageDigest)
  const startup = hash(...template)
  const spec = [
    'env.suite.v1',
    suiteId,
    suiteVersion,
    startup,
    harness,
    storageMode,
    ...suiteFields.map((key) => label(row[key])),
  ]
  const suiteHash = hash(...spec)
  const c = row.check,
    r = row.release
  shape(c, 'backend', 'build', 'scopeHash', ...checkNames, 'recovery', 'proofRef', 'expiresAt')
  shape(r, 'sequence', 'action', 'proofRef')
  const target = choice(c.backend, ['nest', 'java']),
    build = label(c.build)
  const scope = digest(c.scopeHash),
    proof = label(c.proofRef),
    expires = positive(c.expiresAt)
  const flags = checkNames.map((k) => {
    requireThat(typeof c[k] === 'boolean')
    return Number(c[k])
  })
  const recovery = choice(c.recovery, ['pass', 'fail', 'unverified'])
  const checkId = hash('env.check.v1', scope, proof, String(expires), ...flags.map(String), recovery)
  const sequence = positive(r.sequence),
    action = choice(r.action, ['publish', 'retire', 'revoke']),
    releaseProof = label(r.proofRef)
  return {
    suiteId,
    suiteVersion,
    sandbox,
    harness,
    storageMode,
    template,
    startup,
    spec,
    suiteHash,
    target,
    build,
    scope,
    proof,
    expires,
    flags,
    recovery,
    checkId,
    sequence,
    action,
    releaseProof,
  }
}
function grant(row: unknown) {
  shape(
    row,
    'tenant',
    'suiteId',
    'suiteVersion',
    'revision',
    'enabled',
    'teams',
    'policy',
    'maxSteps',
    'proofRef',
    'expiresAt',
  )
  const tenant = id(row.tenant),
    suiteId = id(row.suiteId),
    suiteVersion = label(row.suiteVersion)
  const revision = positive(row.revision),
    enabled = row.enabled,
    policy = label(row.policy)
  const maxSteps = positive(row.maxSteps),
    proof = label(row.proofRef),
    expires = positive(row.expiresAt)
  requireThat(typeof enabled === 'boolean' && Array.isArray(row.teams))
  const teams = new Map<string, string[]>()
  for (const t of row.teams) {
    shape(t, 'team', 'actors')
    const team = id(t.team)
    requireThat(!teams.has(team) && Array.isArray(t.actors))
    teams.set(team, unique(t.actors.map((a: unknown) => id(a))).sort())
  }
  const limits = [
    'env.limits.v1',
    tenant,
    suiteId,
    suiteVersion,
    String(revision),
    String(enabled),
    policy,
    String(maxSteps),
    proof,
    String(expires),
    ...Array.from(teams, ([team, actors]) => team + ':' + actors.join(',')).sort(),
  ]
  return {
    tenant,
    suiteId,
    suiteVersion,
    revision,
    enabled,
    policy,
    maxSteps,
    proof,
    expires,
    teams,
    limits,
    limitsId: hash(...limits),
  }
}

type Suite = ReturnType<typeof suite>
type Grant = ReturnType<typeof grant>
export type Admitted = {
  descriptor: Pick<Suite, 'suiteId' | 'suiteVersion' | 'sandbox' | 'harness' | 'storageMode'> & {
    maxSteps: number
  }
  suiteHash: string
  policy: string
  checkId: string
  proof: string
  expires: number
}
export function suiteKey(suiteId: string, suiteVersion: string) {
  return suiteId + '@' + suiteVersion
}

function register(db: PlatformDatabase, publisher: string, s: Suite, now: number) {
  const [, , templateId, templateVersion, region, account, remote, image, startupRef] = s.template
  const [
    ,
    ,
    ,
    ,
    ,
    ,
    adapterVersion,
    channel,
    channelVersion,
    harnessVersion,
    protocolVersion,
    ,
    ,
    recoveryVersion,
    specRef,
  ] = s.spec
  const { suiteId: key, suiteVersion: version, sandbox, startup, suiteHash, scope } = s
  if (
    s.target !== backend ||
    s.build !== process.env.MIRA_BACKEND_BUILD ||
    scope !== hash('env.scope.v1', backend, s.build, suiteHash)
  )
    return false
  db.run(
    'envPlatformContent',
    startup,
    'env.startup',
    startup,
    s.template.join('\n').length,
    startupRef,
    now,
    now,
  )
  db.run('envTemplate', templateId, templateVersion, sandbox, region, account, remote, image, startup, now)
  if (!db.get('envTemplateMatches', templateId, templateVersion, startup, startupRef)) return false
  db.run('envPlatformContent', suiteHash, 'env.suite', suiteHash, s.spec.join('\n').length, specRef, now, now)
  db.run(
    'envSuite',
    key,
    version,
    templateId,
    templateVersion,
    sandbox,
    adapterVersion,
    channel,
    channelVersion,
    s.harness,
    harnessVersion,
    protocolVersion,
    s.storageMode,
    recoveryVersion,
    hash(specRef),
    suiteHash,
    suiteHash,
    now,
  )
  const current = db.get('envDefinition', key, version)
  if (
    !current ||
    current.suite_hash !== suiteHash ||
    current.startup !== startup ||
    current.signed_spec !== suiteHash ||
    current.startup_ref !== startupRef ||
    current.spec_ref !== specRef
  )
    return false
  db.run('envCheck', s.checkId, key, version, backend, s.build, scope, ...s.flags, s.recovery, s.proof, now)
  if (s.action === 'publish' && (s.expires <= now || s.recovery !== 'pass' || s.flags.includes(0)))
    return false
  db.run(
    'envRelease',
    key,
    version,
    s.sequence,
    s.checkId,
    scope,
    s.action,
    publisher,
    s.releaseProof,
    now,
    key,
    version,
    s.sequence,
  )
  return s.action === 'publish'
}

function recordGrant(db: PlatformDatabase, u: Actor, g: Grant, now: number) {
  const { suiteId, suiteVersion } = g
  if (g.tenant !== u.tenant || !db.get('envKnownSuite', suiteId, suiteVersion)) return
  db.run('envLimits', u.tenant, g.limitsId, g.limitsId, g.limits.join('\n').length, g.proof, now, now)
  db.run(
    'envGrant',
    u.tenant,
    suiteId,
    suiteVersion,
    g.limitsId,
    g.enabled ? 'open' : 'blocked',
    g.revision,
    now,
    now,
  )
}

function allowSuite(
  db: PlatformDatabase,
  u: Actor,
  publisher: string,
  s: Suite,
  g: Grant,
  now: number,
): Admitted | undefined {
  const { suiteId, suiteVersion, sandbox, harness, storageMode } = s
  const actors = g.teams.get(u.team)
  if (!actors || (!u.admin && !actors.includes(u.actor)) || !g.enabled || g.expires <= now) return
  if (
    !db.get(
      'envAllowed',
      u.tenant,
      suiteId,
      suiteVersion,
      g.revision,
      g.limitsId,
      g.proof,
      s.sequence,
      s.checkId,
      publisher,
      s.releaseProof,
      backend,
      s.build,
      s.scope,
    )
  )
    return
  return {
    descriptor: { suiteId, suiteVersion, sandbox, harness, storageMode, maxSteps: g.maxSteps },
    suiteHash: s.suiteHash,
    policy: g.policy,
    checkId: s.checkId,
    proof: hash(s.checkId, String(s.sequence), s.releaseProof, g.limitsId),
    expires: Math.min(s.expires, g.expires),
  }
}

// Only trusted installation data can attest a suite. A failed, expired or
// missing check has no fallback to a previously successful release.
export function loadEnvironments(db: PlatformDatabase, u: Actor) {
  const allowed = new Map<string, Admitted>()
  const file = process.env.MIRA_ENVIRONMENTS_CONFIG
  if (!file || !process.env.MIRA_BACKEND_BUILD) return { allowed, model: undefined }
  try {
    const data = parseObject(readFileSync(file))
    shape(data, 'version', 'publisher', 'model', 'suites', 'grants')
    requireThat(data.version === 1 && Array.isArray(data.suites) && Array.isArray(data.grants))
    const name = id(data.publisher),
      publisher = hash('env.publisher.v1', name),
      now = Date.now()
    const suites = data.suites.map(suite),
      grants = data.grants.map(grant)
    unique(suites.map((s) => suiteKey(s.suiteId, s.suiteVersion)))
    unique(grants.map((g) => g.tenant + ':' + suiteKey(g.suiteId, g.suiteVersion)))
    db.run('account', publisher, name, now, now)
    const published = suites.filter((s) => register(db, publisher, s, now))
    // A withdrawal must take effect even if the same file also suspends the suite.
    for (const g of grants) recordGrant(db, u, g, now)
    for (const s of published) {
      const g = grants.find(
        (g) => g.tenant === u.tenant && g.suiteId === s.suiteId && g.suiteVersion === s.suiteVersion,
      )
      const access = g && allowSuite(db, u, publisher, s, g, now)
      if (access) allowed.set(suiteKey(s.suiteId, s.suiteVersion), access)
    }
    return { allowed, model: model(data.model) }
  } catch {
    throw new Failure('CAPABILITY_UNAVAILABLE')
  }
}
export type EnvironmentRegistry = ReturnType<typeof loadEnvironments>
