import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { emptyConfig } from '@mira/domain/types'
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
} from '../../../src/modules/job-events/public.ts'
import type { Run } from '@mira/domain/types'
import type { Charge } from '@mira/domain/billing'
import type { WorkItem } from '@mira/domain/web'
import { tables } from '../../../src/infrastructure/storage/tables.ts'

const models = () => [{ id: 'local', name: '本机', context: 4096, provider: 'local' as const, ready: true }]
function setup(t: TestContext, file = ':memory:') {
  const s = new Store(file, models)
  const actor = s.onboard()
  const team = s.profile(actor.user).teams[1].id
  const id = s.execute(actor.user, {
    team,
    op: 'agent.save',
    config: { ...emptyConfig('local'), name: '进度联测', prompt: '请回答' },
  }) as string
  s.execute(actor.user, { team, op: 'agent.publish', id, rev: 1, note: '', audience: 'team' })
  const jobs = new Jobs(new Runtime(s))
  const read = (job: string) => jobs.read(actor.user, team, job)
  const close = () => {
    if (s.db.isOpen) s.db.close()
  }
  t.after(close)
  return {
    s,
    team,
    read,
    close,
    send: (extra: { due: number; nonce?: string }) =>
      jobs.start(actor.user, {
        team,
        op: 'send',
        v: 1,
        agent: id,
        text: '机密问题',
        nonce: 'test1',
        ...extra,
      }),
    cancel: (id: string) => jobs.update(actor.user, { team, op: 'cancel', id }),
    page: (id: string, after = 0, limit?: number) => eventPage(s.db, read(id), after, limit),
  }
}
const nums = (n: number, start = 1) => Array.from({ length: n }, (_, i) => i + start)

test('ARCH-01 · 协作事件关联同一任务的父运行，启动失败与待回收分开记录', (t) => {
  const f = setup(t)
  const { id } = f.send({ due: Date.now() + 60000 })
  const run = { id: 'child-run', job: id, parent: 'parent-run', at: Date.now() } as Run
  f.s.saveRun(f.team, run)
  const charge = { kind: 'workspace', run: run.id, root: id, status: 'error' } as Charge
  f.s.atomic(() => {
    recordCall(f.s.db, f.team, charge, { state: 'failed' })
    recordCall(f.s.db, f.team, charge, { state: 'cleanup-pending' })
  })
  const { events } = f.page(id)
  assert.deepEqual(
    events.slice(-2).map((e) => [e.type, e.run, e.parent]),
    [
      ['workspaceFailed', run.id, run.parent],
      ['cleanup', run.id, run.parent],
    ],
  )
})
test('ARCH-01/03 · 回滚不留孤立事件，重开后 10 到 30 补读，分页追加、过期回退与旧库兼容', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-stream-'))
  t.diagnostic(dir)
  const file = join(dir, 'db')
  const f = setup(t, file)
  try {
    const { id } = f.send({ due: Date.now() + 200000 })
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
    const a = f.page(id, 10, 8)
    assert.equal(a.more, true)
    f.s.atomic(add)
    const b = f.page(id, a.next)
    assert.deepEqual(
      [...a.events, ...b.events].map((e) => e.seq),
      nums(21, 11),
    )
    for (const after of [-1, 1.2, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => f.page(id, after))
    for (const limit of [0, 101]) assert.throws(() => f.page(id, 0, limit))
    assert.ok(f.page(id, 900).reset)
    f.s.atomic(() => nums(510).forEach(add))
    const p = f.page(id)
    assert.equal(p.oldest, 30)
    assert.ok(p.reset)
    trimJobEvents(f.s.db, Date.now() + 31 * 86400000)
    const reset = f.page(id, 12)
    assert.equal(reset.head, 541)
    assert.ok(reset.reset)
    f.cancel(id)
    f.close()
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
    f.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
test('ARCH-01/03 · 时钟回拨不得从中间清理，旧数据若已断号则重置到连续的尾段', (t) => {
  const f = setup(t)
  const { id } = f.send({ due: Date.now() + 200000 })
  const db = f.s.db
  const j = f.read(id)
  f.s.atomic(() => {
    for (let i = 0; i < 4; i++) recordChange(db, j, { ...j, due: j.due - 1 })
  })
  const old = Date.now() - 31 * 86400000
  db.prepare('UPDATE jobEvents SET at=? WHERE job=? AND seq IN (1,3,5)').run(old, id)
  assert.equal(trimJobEvents(db), 1)
  const intact = f.page(id, 1)
  assert.equal(intact.reset, false)
  assert.deepEqual(
    intact.events.map((e) => e.seq),
    [2, 3, 4, 5, 6],
  )
  db.prepare('DELETE FROM jobEvents WHERE job=? AND seq IN (3,5)').run(id)
  const gap = f.page(id, 2, 1)
  assert.equal(gap.reset, true)
  assert.equal(gap.oldest, 6)
  assert.deepEqual(
    gap.events.map((e) => e.seq),
    [6],
  )
  f.cancel(id)
  assert.deepEqual(
    f.page(id, 2).events.map((e) => e.seq),
    [6, 7],
  )
  assert.equal(f.page(id, 6).reset, false)
})
test('ARCH-01 · 跨任务分批清理只删连续前缀，保留每个任务的最后序号', (t) => {
  const f = setup(t)
  const jobs: WorkItem[] = []
  const due = Date.now() + 200000
  for (const nonce of ['first', 'second', 'third']) jobs.push(f.read(f.send({ due, nonce }).id))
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
