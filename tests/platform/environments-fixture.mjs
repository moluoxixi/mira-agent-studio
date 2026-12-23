import { createHash } from 'node:crypto'
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const hash = (...parts) => createHash('sha256').update(parts.join('\n')).digest('hex')

// Test attestations exercise admission and storage only. They never create cloud resources.
export function scopeHash(s) {
  const startup = hash(
    'env.template.v1',
    s.sandbox,
    s.templateId,
    s.templateVersion,
    s.region,
    s.accountScope,
    s.providerTemplate,
    s.imageDigest,
    s.startupRef,
  )
  const suite = hash(
    'env.suite.v1',
    s.suiteId,
    s.suiteVersion,
    startup,
    s.harness,
    s.storageMode,
    s.adapterVersion,
    s.channel,
    s.channelVersion,
    s.harnessVersion,
    s.protocolVersion,
    s.storageBackend,
    s.mountProfile,
    s.recoveryVersion,
    s.specRef,
  )
  return hash('env.scope.v1', s.check.backend, s.check.build, suite)
}
export function configureEnvironments(
  f,
  backend,
  { tenant = 'org', team = 'sales', actors = ['operator', 'reader'], expiresAt = Date.now() + 3600000 } = {},
) {
  const file = join(f.dir, 'environments.json')
  const build = 'fixture-' + backend
  f.env.MIRA_ENVIRONMENTS_CONFIG = file
  f.env.MIRA_BACKEND_BUILD = build
  const data = {
    version: 1,
    publisher: 'fixture-issuer',
    model: { modelId: 'standard', modelVersion: 1, providerModel: 'fixture-v1', contextTokens: 8192 },
    suites: [],
    grants: [],
  }
  for (const sandbox of ['aliyun', 'opensandbox'])
    for (const harness of ['codex', 'dsh']) {
      const suiteId = sandbox + '-' + harness,
        suiteVersion = 'v1'
      const s = {
        suiteId,
        suiteVersion,
        sandbox,
        harness,
        storageMode: 'volume',
        templateId: 'template-' + sandbox,
        templateVersion: 'v1',
        region: 'test-site',
        accountScope: 'fixture-account',
        providerTemplate: 'template-' + sandbox,
        imageDigest: hash('fixture-image', sandbox),
        startupRef: 'fixture-startup-' + sandbox,
        adapterVersion: '1',
        channel: 'worker',
        channelVersion: '2',
        harnessVersion: '3',
        protocolVersion: '1',
        storageBackend: 'fixture-storage',
        mountProfile: 'fixture-workspace',
        recoveryVersion: '4',
        specRef: 'fixture-spec-' + suiteId,
        check: {
          backend,
          build,
          policy: true,
          allocation: true,
          hello: true,
          execution: true,
          cleanup: true,
          recovery: 'pass',
          proofRef: 'fixture-test-' + suiteId,
          expiresAt,
        },
        release: { sequence: 1, action: 'publish', proofRef: 'fixture-publish-' + suiteId },
      }
      s.check.scopeHash = scopeHash(s)
      data.suites.push(s)
      data.grants.push({
        tenant,
        suiteId,
        suiteVersion,
        revision: 1,
        enabled: true,
        teams: [{ team, actors: [...actors] }],
        policy: 'fixture-policy',
        maxSteps: 50,
        proofRef: 'fixture-grant-' + suiteId,
        expiresAt,
      })
    }
  const save = () => {
    writeFileSync(file + '.new', JSON.stringify(data), { mode: 0o600 })
    renameSync(file + '.new', file)
  }
  save()
  return { data, save }
}
export function createEnvironment(f, environmentId, sandbox, harness, expectedVersion = 0, stepLimit = 12) {
  return f.ok('/api/v1/environments/create', {
    environmentId,
    name: environmentId,
    stepLimit,
    suiteId: sandbox + '-' + harness,
    suiteVersion: 'v1',
    expectedVersion,
  })
}
export async function createAgent(
  f,
  agentId,
  environmentId,
  collaborators = [],
  revision = 0,
  environmentVersion = 1,
) {
  const created = await f.ok('/api/v1/environments/draft', {
    agentId,
    name: agentId,
    environmentId,
    environmentVersion,
    collaborators,
    revision,
  })
  return f.ok('/api/v1/environments/publish', created)
}
