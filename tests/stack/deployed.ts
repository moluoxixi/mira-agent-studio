import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { type Lab, secret, until } from './engine.ts'
import { central } from './storage.ts'
import { openStorage, closeStorage } from '../../apps/api/src/infrastructure/storage/storage.ts'
import { vault } from './bao.ts'
import { edge, reserve } from './edge.ts'
import { prepareSSO } from './sso.ts'
import { apiFor } from './web.ts'

// Exercise the real process entrypoint with only generated lab credentials.
// No user .env, default Mira database, corporate endpoint or existing account is used.
export async function deployed(lab: Lab, collector: string, stock: string) {
  const { env: storage } = await central(lab)
  const tls = lab.tls()
  const proxy = await edge(lab, tls)
  const { issuer, start, session, env: identity, subjects } = await prepareSSO(lab, tls)
  await start(proxy.origin)
  const db = await openStorage(lab.root)
  const account = db.onboard()
  const login = 'mira-qa',
    password = secret()
  const [first, second] = db.profile(account.user).teams
  try {
    await db.editAccount(account.user, { op: 'profile', login, password, name: '验收管理员' })
    db.logout(account.token)
  } finally {
    await closeStorage(db)
  }
  const { MIRA_MASTER_KEY, MIRA_PG_PASSWORD, MIRA_REDIS_PASSWORD, MIRA_S3_SECRET, ...config } = storage
  const { MIRA_OIDC_CLIENT_SECRET, ...oidc } = identity
  const { source } = await vault(lab, {
    MIRA_MASTER_KEY,
    MIRA_PG_PASSWORD,
    MIRA_REDIS_PASSWORD,
    MIRA_S3_SECRET,
    MIRA_OIDC_CLIENT_SECRET,
  })
  const address = await reserve(lab)
  const base = proxy.origin
  const launch = async () => {
    const env: NodeJS.ProcessEnv = {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      TMPDIR: process.env.TMPDIR,
      PORT: String(address.port),
      NODE_EXTRA_CA_CERTS: tls.crt,
      NODE_DISABLE_COMPILE_CACHE: '1',
      MIRA_DATA_DIR: join(lab.root, 'web'),
      MIRA_DOCKER_HOST: process.env.MIRA_DOCKER_HOST || process.env.DOCKER_HOST,
      MIRA_DIST: process.env.MIRA_DIST,
      MIRA_SANDBOX: 'opensandbox',
      MIRA_OTLP_URL: collector + '/v1/traces',
      MIRA_KEYCLOAK_ROUTES: JSON.stringify({ stock }),
      MIRA_ORIGIN: base,
      ...oidc,
      ...config,
      ...source,
    }
    const proc = spawn(process.execPath, ['apps/api/src/bootstrap/main.ts'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = '',
      stdout = ''
    proc.stdout.on('data', (v) => {
      stdout = (stdout + v).slice(-2000)
    })
    proc.stderr.on('data', (v) => {
      stderr = (stderr + v).slice(-2000)
    })
    const exited = once(proc, 'exit')
    let stopped: Promise<void> | undefined
    const stop = () =>
      (stopped ??= (async () => {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGTERM')
        const timer = setTimeout(() => {
          if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
        }, 35000)
        try {
          const [code, signal] = await exited
          assert.ok(code === 0 && !signal, '验收 Web 进程未正常退出')
          for (const value of [
            password,
            MIRA_MASTER_KEY,
            MIRA_PG_PASSWORD,
            MIRA_REDIS_PASSWORD,
            MIRA_S3_SECRET,
            MIRA_OIDC_CLIENT_SECRET,
          ])
            assert.ok(!stdout.includes(value) && !stderr.includes(value))
        } finally {
          clearTimeout(timer)
        }
      })())
    lab.after(stop)
    await until(
      'Web 进程启动',
      async () => {
        if (proc.exitCode !== null || proc.signalCode !== null)
          throw Error('Web 未能启动。' + stderr.replace(/[\w./+=-]{16,}/g, '…').slice(-150))
        return stdout.includes('Mira Studio')
      },
      45000,
    )
    return stop
  }
  await address.release()
  let stop = await launch()
  const restart = async () => {
    await stop()
    stop = await launch()
  }
  await proxy.start('http://127.0.0.1:' + address.port)
  const headers = { Origin: base, 'Content-Type': 'application/json' }
  const result = await fetch(base + '/api/login', {
    method: 'POST',
    headers,
    body: JSON.stringify({ login, password }),
  })
  assert.equal(result.status, 200)
  const token = result.headers.getSetCookie()[0].split(';')[0].split('=')[1]
  assert.equal((await result.json()).me.id, account.user)
  const operator = { user: account.user, token }
  const admin = apiFor(base, first.id, operator)
  const user = async (name: string, role: string) => {
    const code = await admin.act({ op: 'invite', role })
    const ticket = await session(base, name, code)
    const res = await fetch(base + '/api/start', {
      method: 'POST',
      headers: { ...headers, Cookie: '__Host-mira_session=' + ticket },
      body: '{}',
    })
    const state = await res.json()
    assert.ok(state.me.sso && state.team.id === first.id && state.role === role)
    const actor = { user: state.me.id as string, token: ticket }
    return { api: apiFor(base, first.id, actor), actor }
  }
  return { base, issuer, subjects, team: first.id, other: second.id, admin, user, restart }
}
