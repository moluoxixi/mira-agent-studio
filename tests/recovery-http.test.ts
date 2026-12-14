import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import type { AddressInfo } from 'node:net'
import { application } from '../server/http.ts'
import { Store } from '../server/store.ts'
import { defaultPlan, type RecoveryBoard } from '../shared/recovery.ts'
import type { State } from '../shared/types.ts'

test('通过 HTTP 完成调度设置、备份、演练、重新登录接手和权限收回，拒绝客户端指定路径与冒领', async (t) => {
  const root = mkdtempSync(resolve(tmpdir(), 'recovery-http-'))
  t.diagnostic('本次 HTTP 测试目录 ' + root)
  const previous = process.env
  process.env = { TMPDIR: root, MIRA_BACKUP_DIR: resolve(root, 'managed') }
  const file = resolve(root, 'http.sqlite')
  const store = new Store(file, () => [])
  const server = application(store, {
    generate: async () => {
      throw Error('不应调用模型')
    },
  })
  t.after(async () => {
    try {
      await server.closeWorker()
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
    } finally {
      store.db.close()
      process.env = previous
      rmSync(root, { recursive: true })
      assert.equal(existsSync(root), false)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  async function request(route: string, body: unknown, cookie = '', status = 200) {
    const response = await fetch(origin + '/api/' + route, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await response.json()
    assert.equal(response.status, status, data.message)
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] || '' }
  }
  const first = await request('start', {}),
    second = await request('start', {})
  const owner = first.data as State,
    peer = second.data as State
  const team = owner.team.id,
    admin = first.cookie
  const password = randomBytes(18).toString('hex')
  const account = { name: '接任者', login: 'lab.successor', password }
  await request(
    'profile',
    { name: '原管理员', login: 'lab.initial', password: randomBytes(18).toString('hex') },
    admin,
  )
  await request('profile', account, second.cookie)
  const invitation = await request('action', { op: 'invite', team, role: 'member' }, admin)
  await request('action', { op: 'team.join', code: invitation.data.result }, second.cookie)
  const api = async (op: string, extra: Record<string, unknown> = {}, cookie = admin, status = 200) =>
    (await request('recovery', { team, op, ...extra }, cookie, status)).data
  await api('board', {}, '', 401)
  await api('board', {}, second.cookie, 403)
  await api('backup', { confirm: true }, second.cookie, 403)
  await api('restore', { confirm: true }, admin, 400)
  await api('save', { plan: { ...defaultPlan('sqlite'), intervalMinutes: 40 }, revision: 0 })
  const fakePath = resolve(root, 'caller-path')
  const status: RecoveryBoard = await api('backup', { confirm: true, root: fakePath, dir: fakePath })
  assert.equal(status.copies, 1)
  assert.ok(!JSON.stringify(status).includes(root))
  assert.equal(existsSync(fakePath), false)
  const report: RecoveryBoard = await api('preflight', { confirm: true })
  assert.equal(report.latest.preflight?.ok, true)
  const verified: RecoveryBoard = await api('drill', { confirm: true })
  assert.equal(verified.latest.drill?.ok, true)
  await api('offer', { id: peer.me.id, confirm: true })
  const old = (await api('notice', {}, second.cookie)).offer
  assert.equal(old.fresh, false)
  await api('accept', { id: old.id, confirm: true, login: 'forged' }, second.cookie, 403)
  const fresh = await request('login', account, second.cookie)
  const offer = (await api('notice', {}, fresh.cookie)).offer
  assert.equal(offer.fresh, true)
  assert.equal(offer.id, old.id)
  await api('accept', { id: offer.id, confirm: true }, fresh.cookie)
  await api('board', {}, admin, 401)
  await request('platform', { op: 'list' }, admin, 401)
  await request('platform', { op: 'list' }, fresh.cookie)
  const after: RecoveryBoard = await api('board', {}, fresh.cookie)
  assert.ok(after.alerts.some((item) => item.includes('撤权')))
  assert.equal((await api('drill', { confirm: true }, fresh.cookie)).latest.drill.ok, false)
  await api('backup', { confirm: true }, fresh.cookie)
  assert.equal((await api('drill', { confirm: true }, fresh.cookie)).latest.drill.ok, true)
})
