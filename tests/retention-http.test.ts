import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application } from '../server/http.ts'
import { Store } from '../server/store.ts'
import { backupData, restoreData } from '../server/backup.ts'
import type { State } from '../shared/types.ts'
import type { RetentionView } from '../shared/retention.ts'

test('产品 04 · 本机 HTTP 预览、越权拒绝、按范围执行和恢复账本联验', async (t) => {
  const env = process.env
  process.env = {}
  const root = mkdtempSync(join(tmpdir(), 'mira-retention-http-'))
  t.diagnostic('专属临时目录 ' + root)
  const path = join(root, 'retention.sqlite')
  t.after(() => {
    process.env = env
    const safe = /^(?:retention\.sqlite(?:-wal|-shm)?|copies|restored)$/
    assert.ok(readdirSync(root).every((f) => safe.test(f)))
    rmSync(root, { recursive: true, force: true })
    assert.equal(existsSync(root), false)
  })
  const store = new Store(path, () => [
    { id: 'local', provider: 'local', context: 8192, ready: true, name: '模拟' },
  ])
  const server = application(store, {
    generate: async () => {
      throw Error('保留设置不得调用模型')
    },
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const post = (x: object, cookie = '', route = 'retention') =>
      fetch(base + '/api/' + route, {
        method: 'POST',
        headers: { Origin: base, Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify(x),
      })
    const start = await post({}, '', 'start')
    const cookie = start.headers.get('set-cookie')!.split(';')[0]
    const state = (await start.json()) as State
    const team = state.team.id
    const second = await post({}, '', 'start')
    const other = second.headers.get('set-cookie')!.split(';')[0]
    const person = ((await second.json()) as State).me.id
    const code = store.execute(state.me.id, { team, op: 'invite', role: 'member' })
    store.execute(person, { op: 'team.join', code })
    assert.equal((await post({ op: 'list', team })).status, 401)
    assert.equal((await post({ op: 'list', team }, other)).status, 403)
    const call = async (x: object) => {
      const response = await post({ team, ...x }, cookie)
      assert.equal(response.status, 200)
      return (await response.json()) as RetentionView
    }
    const marker = '模拟记忆不对管理员公开'
    const insert = store.db.prepare('INSERT INTO staffMemories VALUES (?,?,?,?,?)')
    for (const [id, updated] of [
      ['old', 1],
      ['keep', Date.now()],
    ] as const)
      insert.run(
        id,
        team,
        'test-worker',
        'personal-scope',
        JSON.stringify({ id, updated, lane: 'personal', text: marker }),
      )
    const policy = (await call({ op: 'list' })).policies.find((p) => p.kind === 'memory')!
    const view = await call({ op: 'preview', policy })
    assert.equal(view.preview?.count, 1)
    assert.doesNotMatch(
      JSON.stringify(view),
      new RegExp([marker, 'test-worker', 'personal-scope', person].join('|')),
    )
    const submit = {
      op: 'apply',
      team,
      policy,
      token: view.preview!.token,
      at: view.preview!.at,
      confirmed: true,
    }
    assert.equal((await post(submit, other)).status, 403)
    const snapshot = await backupData(path, join(root, 'copies'))
    assert.equal((await call(submit)).policies.find((p) => p.kind === 'memory')?.last?.count, 1)
    assert.equal((await post(submit, cookie)).status, 409)
    assert.equal(store.db.prepare("SELECT 1 FROM staffMemories WHERE id='old'").get(), undefined)
    assert.ok(store.db.prepare("SELECT 1 FROM staffMemories WHERE id='keep'").get())
    await assert.rejects(restoreData(snapshot.dir, join(root, 'stale'), store.db), /删除|撤权/)
    assert.equal(existsSync(join(root, 'stale')), false)
    const fresh = await backupData(path, join(root, 'copies'))
    await restoreData(fresh.dir, join(root, 'restored'), store.db)
    const restored = new Store(join(root, 'restored', 'mira.sqlite'), () => [])
    try {
      assert.equal(restored.db.prepare("SELECT 1 FROM staffMemories WHERE id='old'").get(), undefined)
      assert.ok(restored.db.prepare("SELECT 1 FROM staffMemories WHERE id='keep'").get())
      assert.ok(
        restored.db.prepare("SELECT 1 FROM retentionPolicies WHERE team=? AND kind='memory'").get(team),
      )
    } finally {
      restored.db.close()
    }
  } finally {
    await server.closeWorker()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    store.db.close()
  }
})
