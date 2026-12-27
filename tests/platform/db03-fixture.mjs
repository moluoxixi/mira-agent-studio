import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { key, root, startup } from './fixture.mjs'

const actions = (prefix, names) => names.split(' ').map((name) => prefix + '.' + name)
const operator = [
  ...actions('spaces', 'list members create add remove rename transfer appoint role mode candidates'),
  'audit.list',
  'integration.status',
  ...actions('budget', 'balance correct alerts baseline exception ledger requests'),
  ...actions('runtime', 'catalog configure check publish withdraw bind inspect enqueue'),
  ...actions('enterprise', 'admin read write confirm receipt cancel'),
  ...actions('skills', 'save publish list draft read export diff distribute revoke copy grant'),
  ...actions('souls', 'save import publish list draft read export diff copy grant'),
  ...actions('catalog', 'submit review accept withdraw list resolve'),
]
const reader = [
  'spaces.list',
  'spaces.members',
  'runtime.catalog',
  ...actions('enterprise', 'read write confirm receipt'),
]
const reviewer = [
  'catalog.list',
  'catalog.review',
  'enterprise.review',
  'enterprise.read',
  'spaces.list',
  'spaces.mode.review',
  'budget.decide',
  'budget.requests',
]
const node = actions(
  'runtime',
  'claim status renew observe connect mount context generate freeze save release abort handback reclaim cleanup',
)
export function tenant(name) {
  const member = (actor, permissions, workload = false) => ({
    actor,
    permissions: [...permissions],
    tokenEnv: ('TEST_' + name + '_' + actor).toUpperCase(),
    space: 'sales',
    node: workload,
  })
  return {
    tenant: name,
    budgetE8: 10000000000,
    members: [
      member('admin', operator),
      member('reader', reader),
      member('reviewer', reviewer),
      member('node', node, true),
      member('node2', node, true),
    ],
    spaces: [
      {
        spaceId: 'sales',
        name: '销售',
        owner: 'admin',
        members: ['admin', 'reader', 'reviewer', 'node', 'node2'],
      },
      { spaceId: 'store', name: '门店', owner: 'admin', members: ['admin', 'reader'] },
    ],
  }
}

export async function db03Fixture(t, options = {}) {
  const backend = process.env.MIRA_TEST_DB03_RUN
    ? process.env.MIRA_TEST_DB03_BACKEND
    : (options.backend ?? process.env.MIRA_TEST_DB03_BACKEND ?? 'java')
  assert.ok(['java', 'hono'].includes(backend), '未知 DB03 测试后端')
  const dir = mkdtempSync(join(tmpdir(), 'mira-db03-'))
  const database = join(dir, 'db03.sqlite')
  const file = join(dir, 'profile.json')
  const config = {
    schemaVersion: 'DB03',
    dialect: 'sqlite',
    installationId: 'installation-' + key().slice(0, 16),
    capabilities: [...new Set(['access', 'budget', ...(options.capabilities ?? [])])],
    keyEnv: 'MIRA_TEST_DATA_KEY',
    rehearsal: true,
    tenants: options.tenants ?? [tenant('north'), tenant('south')],
  }
  const env = {
    MIRA_PLATFORM_CONFIG: file,
    MIRA_PLATFORM_DB: database,
    MIRA_PLATFORM_ROOT: dir,
    JDK_JAVA_OPTIONS: '-XX:ActiveProcessorCount=2 -XX:TieredStopAtLevel=1',
    MIRA_PLATFORM_PORT: '0',
    MIRA_TEST_DATA_KEY: key(),
  }
  const tokens = {}
  for (const item of config.tenants) {
    for (const user of item.members) {
      if (!user.tokenEnv) continue
      const label =
        item.tenant === 'north' ? user.actor : item.tenant + user.actor[0].toUpperCase() + user.actor.slice(1)
      tokens[label] = user.tokenEnv
      env[user.tokenEnv] = key()
    }
  }
  const save = () => {
    writeFileSync(file + '.new', JSON.stringify(config), { mode: 0o600 })
    renameSync(file + '.new', file)
  }
  let service, base
  const stop = async () => {
    await service?.close()
    service = undefined
  }
  t.after(async () => {
    try {
      await stop()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  const migrations = 'platform/v1/migrations/db03'
  cpSync(join(root, migrations), join(dir, migrations), { recursive: true })
  const run = process.env.MIRA_TEST_DB03_RUN
  if (run) assert.ok(!process.env.MIRA_TEST_JAVA_JAR, '正式对照不得使用替代产物')
  if (backend === 'java' && process.env.MIRA_TEST_JAVA_JAR)
    copyFileSync(process.env.MIRA_TEST_JAVA_JAR, join(dir, 'mira-api-java.jar'))
  const start = async () => {
    await stop()
    save()
    service = startup(backend, env, dir, options.onMetric)
    base = await service.ready
    const profile = await fetch(base + '/api/v1/profile', {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(profile.status, 200)
    const actual = await profile.json()
    assert.deepEqual(actual, { backend, schemaVersion: 'DB03' })
    if (run) {
      const tag = (value) => createHash('sha256').update(value).digest('hex')
      console.log(
        'DB03-PROFILE ' +
          JSON.stringify({
            ...actual,
            run,
            group: process.env.MIRA_TEST_DB03_GROUP,
            pid: service.pid,
            install: config.installationId,
            storage: tag(env.MIRA_PLATFORM_DB),
            account: tag(env[Object.values(tokens)[0]]),
          }),
      )
    }
    return base
  }
  const headers = (actor = 'admin', space) => {
    const value = { 'Content-Type': 'application/json' }
    if (actor) value.Authorization = 'Bearer ' + (env[tokens[actor]] ?? actor)
    if (space) value['X-Mira-Space'] = space
    return value
  }
  const call = async (path, body = {}, actor = 'admin', space) => {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: headers(actor, space),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    })
    assert.equal(res.headers.get('cache-control'), 'no-store')
    return { status: res.status, body: await res.json() }
  }
  return {
    backend,
    dir,
    database,
    config,
    env,
    save,
    start,
    stop,
    headers,
    call,
    get base() {
      return base
    },
    async ok(...args) {
      const result = await call(...args)
      assert.equal(result.status, 200, args[0] + ' ' + (result.body.code ?? 'unexpected response'))
      return result.body
    },
    async reject(status, code, ...args) {
      const result = await call(...args)
      assert.deepEqual(result, { status, body: { code } }, args[0])
    },
    async refuseStart(patch = {}) {
      save()
      const child = startup(backend, { ...env, ...patch }, dir)
      try {
        await assert.rejects(child.ready, /MIRA_PLATFORM_START_FAILED/)
      } finally {
        await child.close()
      }
    },
    sql(work, readOnly = true) {
      const db = new DatabaseSync(env.MIRA_PLATFORM_DB, { readOnly })
      try {
        db.exec('PRAGMA busy_timeout=3000')
        return work(db)
      } finally {
        db.close()
      }
    },
  }
}
