import { writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { fixture, user, hit, key, mapping } from './fixture.mjs'
import { configureEnvironments, createEnvironment, createAgent } from './environments-fixture.mjs'

const hash = (...values) => createHash('sha256').update(values.join('\n')).digest('hex')
export const proof = (ticket, mount, stage, ...fields) =>
  hash('reference-node-v1', ticket.runId, ticket.instanceId, stage, mount.requestHash, ...fields)
export const cleanupProofs = (t, m) =>
  Object.fromEntries(['stop', 'detach', 'terminate', 'cleanup'].map((p) => [p + 'Proof', proof(t, m, p)]))
export function configureRuntime(
  f,
  { tenant = 'org', team = 'sales', suiteIds = ['opensandbox-codex'], leaseMs = 120000 } = {},
) {
  const data = {
    version: 1,
    mode: 'rehearsal',
    tenant,
    team,
    nodeId: 'isolated',
    tokenEnv: 'NODE_GRANT',
    suiteIds,
    leaseMs,
  }
  const file = join(f.dir, 'node.json')
  f.env.NODE_GRANT = key()
  f.env.MIRA_RUNTIME_CONFIG = file
  const save = () => {
    writeFileSync(file + '.new', JSON.stringify(data), { mode: 0o600 })
    renameSync(file + '.new', file)
  }
  save()
  const options = {
    token: f.env.NODE_GRANT,
    storageKey: key(),
    slotDir: join(f.dir, 'slot'),
    diskDir: join(f.dir, 'disk'),
  }
  for (const dir of [options.slotDir, options.diskDir]) mkdirSync(dir, { mode: 0o700 })
  return { data, save, options }
}
export async function setupRuntime(
  t,
  backend,
  {
    provider,
    leaseMs,
    tenant = 'org',
    sandbox = 'opensandbox',
    harness = 'codex',
    suiteIds = [sandbox + '-' + harness],
  } = {},
) {
  const f = await fixture(t, backend)
  f.config.actors.push(user(tenant, 'ADMIN'), user(tenant, 'READER', 'reader', false))
  const registry = configureEnvironments(f, backend, { tenant })
  const runtime = configureRuntime(f, { tenant, leaseMs, suiteIds })
  if (provider) {
    const s = mapping(tenant, provider, f.upstream)
    f.config.sources.push(s)
    f.setProvider(() => ({ response: hit(provider, s.dataset, '获准材料片段') }))
  }
  const base = await f.start()
  if (provider) await f.ok('bind', { sourceId: 'guide', requestId: 'first' })
  await createEnvironment(f, 'first', sandbox, harness)
  if (provider) {
    const draft = await f.ok('/api/v1/environments/draft', {
      agentId: 'A',
      revision: 0,
      name: 'A',
      environmentId: 'first',
      environmentVersion: 1,
      collaborators: [],
      useKnowledge: true,
    })
    await f.ok('/api/v1/environments/publish', draft)
  } else await createAgent(f, 'A', 'first')
  const path = '/api/v1/runtime/'
  const node = (op, body, token = 'NODE_GRANT') => f.ok(path + op, body, token)
  const deny = (code, reason, op, body, token = 'NODE_GRANT') =>
    f.reject(code, reason, path + op, body, token)
  const submit = (override = {}) =>
    f.ok(
      '/api/v1/conversations/submit',
      { submissionId: randomUUID(), agentId: 'A', agentVersion: 1, text: '材料', ...override },
      'READER',
    )
  const claim = async (requestId = randomUUID()) => node('claim', { requestId })
  const mount = ({ ticket, mount }, resourceId = randomUUID()) =>
    node('mount', {
      ticket,
      mount,
      resourceId,
      mountProof: proof(ticket, mount, 'mount', mount.baseDigest, mount.historyHash),
    })
  const options = { ...runtime.options, base }
  return { f, node, deny, submit, claim, mount, registry, runtime, options }
}

export async function configureApproval(f) {
  const approval = '/api/v1/approvals/'
  const file = join(f.dir, 'approval-runtime.json')
  f.env.MIRA_APPROVAL_POLICY = file
  const rule = { tenant: 'org', team: 'sales', agentId: 'A', assignee: 'operator', ttlSeconds: 3600 }
  const save = (rules = [rule]) => {
    writeFileSync(file + '.new', JSON.stringify({ version: 1, rules }), { mode: 0o600 })
    renameSync(file + '.new', file)
  }
  save()
  const base = await f.start()
  const review = async (decision) => {
    const {
      items: [{ jobId, revision, approvalRequestId }],
    } = await f.ok(approval + 'pending')
    return f.ok(approval + 'decide', {
      jobId,
      approvalRequestId,
      decision,
      commandId: randomUUID(),
      expectedRevision: revision,
    })
  }
  return { save, review, rule, base }
}
