import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import type { AddressInfo } from 'node:net'
import { application } from '../server/http.ts'
import { Store } from '../server/store.ts'
import type { State } from '../shared/types.ts'
import type { WorkList } from '../shared/web.ts'

test('QA-02 · HTTP 聊天重开 SQLite 后续查，同一版本只处理一次，接口只回传判定，日志不含原始字段', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-verification-'))
  t.diagnostic('本次测试专属临时目录 ' + dir)
  const path = join(dir, 'verification.sqlite')
  let calls = 0
  const start = async () => {
    const db = new Store(path, () => [
      { id: 'local', name: '离线核验', ready: true, provider: 'local', context: 8192 },
    ])
    const server = application(db, {
      generate: async (g) => {
        calls++
        g.usage?.(10, 3)
        return { text: '库存全部正常。', tokens: 13 }
      },
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const post = (route: string, x: unknown, cookie = '') =>
      fetch(origin + '/api/' + route, {
        method: 'POST',
        headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify(x),
      })
    async function close() {
      await server.closeWorker()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      db.db.close()
    }
    return { db, post, close }
  }
  let app: Awaited<ReturnType<typeof start>> | undefined
  t.after(async () => {
    await app?.close()
    const files = readdirSync(dir)
    assert.ok(files.every((f) => /^verification\.sqlite(?:-wal|-shm)?$/.test(f)))
    rmSync(dir, { recursive: true })
  })
  app = await start()
  const login = await app.post('start', {})
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const s = (await login.json()) as State
  const team = s.team.id,
    agent = s.team.agents[0]
  const file = {
    name: '库房.csv',
    text:
      '商品编号,库存,单位\n' +
      Array.from({ length: 1001 }, (_, i) => (i === 1000 ? 'STK09041,-7954,件' : 'STK' + i + ',2,件')).join(
        '\n',
      ),
  }
  const response = await app.post(
    'jobs',
    { op: 'send', team, agent: agent.id, v: agent.live, text: '逐行检查全部库存', files: [file] },
    cookie,
  )
  assert.equal(response.status, 200)
  const { id, session } = await response.json()
  const read = async () => {
    const res = await app!.post('jobs', { team, session, op: 'list' }, cookie)
    assert.equal(res.status, 200)
    return ((await res.json()) as WorkList).items[0]
  }
  let item = await read()
  for (let i = 0; i < 100 && item.status !== 'done'; i++) {
    assert.notEqual(item.status, 'error', item.error)
    await wait(25)
    item = await read()
  }
  assert.equal(item.dataVerification?.canContinue, true)
  assert.equal(item.dataVerification?.tables[0].pending, 1)
  await app.close()
  app = undefined
  app = await start()
  const x = { team, id, op: 'continue', runId: item.runId, at: item.dataVerification!.at }
  assert.equal((await app.post('verification', x)).status, 401)
  const outsider = await app.post('start', {})
  const stranger = outsider.headers.get('set-cookie')!.split(';')[0]
  assert.equal((await app.post('verification', x, stranger)).status, 403)
  const res = await app.post('verification', x, cookie)
  assert.equal(res.status, 200)
  assert.deepEqual(Object.keys(await res.json()).sort(), ['at', 'status'])
  assert.equal((await app.post('verification', x, cookie)).status, 409)
  const next = await read()
  assert.equal(next.dataVerification?.tables[0].checked, 1001)
  assert.equal(next.dataVerification?.canContinue, false)
  assert.match(next.answer, /STK09041.*-7954件/)
  assert.equal(calls, 1)
  for (const table of ['logEvents', 'quality', 'runs']) {
    const rows = app.db.db.prepare('SELECT body FROM ' + table + ' WHERE team=?').all(team)
    assert.doesNotMatch(JSON.stringify(rows), /STK09041|-7954件|库房\.csv|成功检查|逐行检查全部库存/)
  }
})
