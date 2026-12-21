import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import {
  headOf,
  eventPage,
  trimJobEvents,
  recordChange,
  recordCall,
} from '../../../src/modules/jobs/job-events.ts'
import type { Run } from '@mira/domain/types'
import type { Charge } from '@mira/domain/billing'
import type { JobEvent } from '@mira/contracts/jobs/events'
import type { WorkItem } from '@mira/domain/web'
import { tables } from '../../../src/infrastructure/storage/tables.ts'
import { setup, models } from '../../../../../tests/helpers/job-events.ts'
const nums = (n: number, start = 1) => Array.from({ length: n }, (_, i) => i + start)
const events = (body: string) =>
  body
    .split('\n\n')
    .filter((block) => block.includes('event: job\n'))
    .map((block) => JSON.parse(block.split('data: ')[1]) as JobEvent)

test('ARCH-01/02/03 · 正式任务两端订阅，断线期间继续；同一游标有序补读且不会多办一次', async (t) => {
  const f = await setup(t)
  const job = await f.send()
  assert.deepEqual(await f.send(), job)
  const first = await f.stream(job.id, '?limit=1')
  assert.equal(first.status, 200)
  assert.match(first.headers.get('content-type')!, /event-stream/)
  const reader = first.body!.pipeThrough(new TextDecoderStream()).getReader()
  let body = ''
  while (!body.includes('文稿开头')) {
    const r = await reader.read()
    assert.equal(r.done, false)
    body += r.value
  }
  const previous = events(body)
  assert.deepEqual(
    previous.map((e) => e.seq),
    nums(previous.length),
  )
  const second = await f.stream(job.id)
  await reader.cancel()
  f.finish()
  const all = await second.text()
  const list = events(all)
  assert.match(all, /event: end/)
  assert.match(all, /仅本人可见/)
  assert.deepEqual(
    list.map((e) => e.seq),
    nums(list.length),
  )
  assert.deepEqual(
    list.filter((e) => e.type !== 'text').map((e) => e.type),
    ['created', 'queued', 'started', 'run', 'model', 'modelResult', 'done'],
  )
  assert.equal(f.count(), 1)
  const again = await (
    await f.stream(job.id, '?after_seq=0&limit=2', { 'Last-Event-ID': String(previous.length) })
  ).text()
  assert.deepEqual(events(again), list.slice(previous.length))
  assert.deepEqual((await f.page(job.id)).events, list)
  assert.doesNotMatch(JSON.stringify(list), /机密问题|文稿开头|仅本人可见/)
  assert.equal(list.at(-1)?.run, f.read(job.id).runId)
  assert.equal((await f.post({ op: 'delete', session: job.session })).status, 200)
  assert.equal(headOf(f.s.db, f.team, job.id), 0)
  assert.equal((await f.get(job.id)).status, 403)
})
test('ARCH-02 · 关闭唯一页面不取消后台任务，后续客户端只读取已完成的状态', async (t) => {
  const f = await setup(t)
  const { id } = await f.send()
  await (await f.stream(id)).body!.cancel()
  f.finish()
  for (let i = 0; i < 100 && f.read(id).status !== 'done'; i++) await wait(15)
  assert.equal(f.read(id).status, 'done')
  const page = await f.page(id)
  assert.match(await (await f.stream(id, '?after_seq=' + page.head)).text(), /文稿开头仅本人可见/)
  assert.equal(f.count(), 1)
})
test('ARCH-01 · 协作事件关联同一任务的父运行，启动失败与待回收分开记录', async (t) => {
  const f = await setup(t)
  const { id } = await f.send({ due: Date.now() + 60000 })
  const run = { id: 'child-run', job: id, parent: 'parent-run', at: Date.now() } as Run
  f.s.saveRun(f.team, run)
  const charge = { kind: 'workspace', run: run.id, root: id, status: 'error' } as Charge
  f.s.atomic(() => {
    recordCall(f.s.db, f.team, charge, { state: 'failed' })
    recordCall(f.s.db, f.team, charge, { state: 'cleanup-pending' })
  })
  const { events } = await f.page(id)
  assert.deepEqual(
    events.slice(-2).map((e) => [e.type, e.run, e.parent]),
    [
      ['workspaceFailed', run.id, run.parent],
      ['cleanup', run.id, run.parent],
    ],
  )
})
test('ARCH-02 · 登录退出、撤回发布与跨团队隔离，失效后结束已建连接', async (t) => {
  for (const offline of [true, false]) {
    const f = await setup(t)
    const { id } = await f.send({ due: Date.now() + 60000 })
    const other = f.s.onboard()
    assert.equal((await f.get(id, '', { Cookie: 'mira_session=' + other.token })).status, 403)
    assert.equal((await f.get(id, '', {}, f.s.profile(f.actor.user).teams[0].id)).status, 403)
    assert.equal((await f.get(id, '', { Cookie: '' })).status, 401)
    assert.equal((await f.get(id, '', { 'X-Mira-User': other.user })).status, 409)
    assert.equal((await f.get(id, '', { Origin: 'http://localhost:55555' })).status, 403)
    const stream = await f.stream(id)
    if (offline) f.s.execute(f.actor.user, { team: f.team, op: 'agent.offline', id: f.id, rev: 1 })
    else f.s.logout(f.actor.token)
    const body = await stream.text()
    assert.match(body, /event: revoked/)
    assert.doesNotMatch(body, /机密问题|仅本人可见/)
    assert.equal((await f.stream(id)).status, offline ? 403 : 401)
    await f.close()
  }
})
test('ARCH-01/03 · 回滚不留孤立事件，重开后 10 到 30 补读，分页追加、过期回退与旧库兼容', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-stream-'))
  t.diagnostic(dir)
  const file = join(dir, 'db')
  const f = await setup(t, file)
  try {
    const { id } = await f.send({ due: Date.now() + 200000 })
    const j = f.read(id)
    const add = () => recordChange(f.s.db, j, { ...j, due: j.due - 1 })
    assert.throws(() =>
      f.s.atomic(() => {
        add()
        throw Error('rollback')
      }),
    )
    assert.equal(headOf(f.s.db, f.team, id), 2)
    f.s.atomic(() => nums(28).forEach(add))
    const a = await f.page(id, '?after_seq=10&limit=8')
    assert.equal(a.more, true)
    f.s.atomic(add)
    const b = await f.page(id, '?after_seq=' + a.next)
    assert.deepEqual(
      [...a.events, ...b.events].map((e) => e.seq),
      nums(21, 11),
    )
    for (const q of [
      '?after_seq=-1',
      '?after_seq=1.2',
      '?after_seq=3&after_seq=4',
      '?after_seq=9007199254740992',
      '?limit=0',
      '?limit=101',
    ])
      assert.equal((await f.get(id, q)).status, 400)
    assert.ok((await f.page(id, '?after_seq=900')).reset)
    f.s.atomic(() => nums(510).forEach(add))
    const p = await f.page(id)
    assert.equal(p.oldest, 30)
    assert.ok(p.reset)
    trimJobEvents(f.s.db, Date.now() + 31 * 86400000)
    const reset = await f.page(id, '?after_seq=12')
    assert.equal(reset.head, 541)
    assert.ok(reset.reset)
    const stream = await f.stream(id, '?after_seq=12')
    assert.equal((await f.post({ op: 'cancel', id })).status, 200)
    assert.match(await stream.text(), /event: reset/)
    await f.close()
    const again = new Store(file, models)
    assert.equal(headOf(again.db, j.team, id), 542)
    assert.ok(tables.includes('jobEvents'))
    again.db.exec('DROP TRIGGER erase_job_events; DROP TABLE jobEvents')
    again.db.close()
    const old = new Store(file, models)
    assert.equal(eventPage(old.db, j, 0).events.length, 0)
    assert.equal(old.db.prepare('SELECT status FROM jobs WHERE id=?').get(id)?.status, 'cancelled')
    old.db.close()
  } finally {
    await f.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
test('ARCH-01/03 · 时钟回拨不得从中间清理，旧数据若已断号则重置到连续的尾段', async (t) => {
  const f = await setup(t)
  const { id } = await f.send({ due: Date.now() + 200000 })
  const db = f.s.db
  const j = f.read(id)
  f.s.atomic(() => {
    for (let i = 0; i < 4; i++) recordChange(db, j, { ...j, due: j.due - 1 })
  })
  const old = Date.now() - 31 * 86400000
  db.prepare('UPDATE jobEvents SET at=? WHERE job=? AND seq IN (1,3,5)').run(old, id)
  assert.equal(trimJobEvents(db), 1)
  const intact = await f.page(id, '?after_seq=1')
  assert.equal(intact.reset, false)
  assert.deepEqual(
    intact.events.map((e) => e.seq),
    [2, 3, 4, 5, 6],
  )
  db.prepare('DELETE FROM jobEvents WHERE job=? AND seq IN (3,5)').run(id)
  const gap = await f.page(id, '?after_seq=2&limit=1')
  assert.equal(gap.reset, true)
  assert.equal(gap.oldest, 6)
  assert.deepEqual(
    gap.events.map((e) => e.seq),
    [6],
  )
  const stream = await f.stream(id, '?after_seq=2&limit=1')
  assert.equal((await f.post({ op: 'cancel', id })).status, 200)
  const body = await stream.text()
  assert.equal(body.match(/event: reset/g)?.length, 1)
  assert.deepEqual(
    events(body).map((e) => e.seq),
    [6, 7],
  )
  assert.equal((await f.page(id, '?after_seq=6')).reset, false)
})
test('ARCH-01 · 跨任务分批清理只删连续前缀，保留每个任务的最后序号', async (t) => {
  const f = await setup(t)
  const jobs: WorkItem[] = []
  const due = Date.now() + 200000
  for (const nonce of ['first', 'second', 'third']) jobs.push(f.read((await f.send({ due, nonce })).id))
  const db = f.s.db
  f.s.atomic(() => {
    for (const j of jobs) for (let i = 0; i < 510; i++) recordChange(db, j, { ...j, due: j.due - 1 })
    // Simulate out-of-order timestamps, all beyond the retention period.
    db.prepare('UPDATE jobEvents SET at=?-seq').run(Date.now() - 31 * 86400000)
  })
  assert.equal(trimJobEvents(db), 1000)
  for (const j of jobs) {
    const row = db
      .prepare('SELECT min(seq) AS first,max(seq) AS last,count(*) AS total FROM jobEvents WHERE job=?')
      .get(j.id)!
    assert.equal(row.last, 512)
    assert.equal(Number(row.first) + Number(row.total), 513)
  }
  assert.equal(trimJobEvents(db), 533)
  assert.equal(trimJobEvents(db), 0)
  for (const j of jobs) {
    f.s.atomic(() => recordChange(db, j, { ...j, due: j.due - 1 }))
    const page = eventPage(db, j, 0)
    assert.ok(page.reset)
    assert.deepEqual(
      page.events.map((e) => e.seq),
      [512, 513],
    )
  }
})

test('ARCH-02/03 · 八端流式补读与实时写入互相交错，达到上限可降级，终态后回收名额', async (t) => {
  const f = await setup(t)
  const { id } = await f.send({ due: Date.now() + 120000 })
  const item = f.read(id)
  const add = () => recordChange(f.s.db, item, { ...item, due: item.due - 1 })
  f.s.atomic(() => nums(40).forEach(add))
  const streams = await Promise.all(nums(8).map(() => f.stream(id, '?after_seq=10&limit=2')))
  assert.ok(streams.every((s) => s.ok))
  assert.equal((await f.stream(id)).status, 429)
  assert.equal((await f.page(id)).head, 42)
  for (let i = 0; i < 16; i++) {
    f.s.atomic(() => nums(16).forEach(add))
    await wait(1)
  }
  assert.equal((await f.post({ op: 'cancel', id })).status, 200)
  const last = headOf(f.s.db, f.team, id)
  assert.equal(last, 299)
  for (const stream of streams) {
    const all = events(await stream.text())
    assert.deepEqual(
      all.map((e) => e.seq),
      nums(last - 10, 11),
    )
    assert.equal(all.at(-1)?.type, 'cancelled')
  }
  assert.match(await (await f.stream(id, '?after_seq=299')).text(), /event: end/)
  assert.equal(f.count(), 0)
})
test('ARCH-02 · 模拟一个客户端无法继续接收，其他订阅和取消照常完成，超时连接被释放', async (t) => {
  const f = await setup(t)
  let blocked = false,
    closed = false
  f.server.prependListener('request', (req, res) => {
    if (req.headers['x-test-slow'] !== 'yes') return
    const original = res.write.bind(res)
    res.write = ((data: string) => {
      original(data)
      blocked = true
      return false
    }) as typeof res.write
    res.on('close', () => {
      closed = true
    })
  })
  const { id } = await f.send({ due: Date.now() + 120000 })
  const slow = await f.stream(id, '', { 'x-test-slow': 'yes' })
  const dropped = slow.text().then(
    () => false,
    () => true,
  )
  const normal = await f.stream(id)
  assert.ok(blocked)
  assert.equal((await f.post({ op: 'cancel', id })).status, 200)
  assert.match(await normal.text(), /event: end/)
  assert.equal(closed, false)
  assert.equal(await dropped, true)
  await wait(10)
  assert.equal(closed, true)
})
