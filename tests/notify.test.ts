import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Store } from '../server/store.ts'
import { Runtime } from '../server/runtime.ts'
import { Jobs } from '../server/jobs.ts'
import { notifyApi, tickNotify } from '../server/notify.ts'
import { inboxApi, inboxCount } from '../server/inbox.ts'
import type { InboxBoard } from '../shared/inbox.ts'

function setup(t: TestContext) {
  const original = globalThis.fetch,
    env = process.env
  const db = new Store(':memory:', () => [
    { id: 'local', provider: 'local', ready: true, context: 8192, name: '本机' },
  ])
  const owner = db.onboard().user,
    team = db.profile(owner).teams[0].id
  const actor = db.onboard().user
  db.execute(actor, {
    team,
    op: 'team.join',
    code: db.execute(owner, { team, op: 'invite', role: 'member' }),
  })
  const jobs = new Jobs(
    new Runtime(db, async () => {
      throw Error('不会触发生成')
    }),
  )
  const run = () =>
    jobs.start(actor, {
      team,
      op: 'send',
      agent: db.space(owner, team).team.agents[0].id,
      v: 1,
      text: '私有申请-不可发送',
      approval: true,
    })
  t.after(async () => {
    globalThis.fetch = original
    process.env = env
    await jobs.close()
    db.db.close()
  })
  process.env = {
    MIRA_NOTICE_URL: 'https://notices.example.test/remind',
    MIRA_NOTICE_KEY: 'inert-test-notice-value',
    MIRA_NOTICE_DIRECTORY: JSON.stringify([{ team, user: owner, recipient: 'person-31' }]),
  }
  const sent: { id: string; recipient: string; template: string }[] = []
  let next = 0
  globalThis.fetch = async (url, init) => {
    assert.equal(url, process.env.MIRA_NOTICE_URL)
    assert.equal(init?.redirect, 'error')
    const body = JSON.parse(String(init!.body))
    sent.push(body)
    assert.equal(new Headers(init?.headers).get('Idempotency-Key'), body.id)
    return next === 0
      ? new Response(null, { status: 429 })
      : next === 1
        ? Response.json({ id: body.id, accepted: true })
        : Promise.reject(Error('无回执'))
  }
  const show = (who = owner) => notifyApi(db, who, { team, op: 'list' })
  const act = async (op: string, extra: Record<string, unknown> = {}, who = owner) =>
    notifyApi(db, who, { team, op, stamp: (await show(who)).stamp, confirm: true, ...extra })
  const ready = async () => {
    await act('approve')
    await act('optIn')
  }
  return {
    db,
    owner,
    team,
    actor,
    run,
    show,
    act,
    ready,
    sent,
    mode: (v: number) => {
      next = v
    },
    tick: () => tickNotify(db),
  }
}
test('提醒默认关闭、本人选择、失败不丢待办、原编号重试、确认后不重复且不泄露正文', async (t) => {
  const f = setup(t)
  f.run()
  await f.tick()
  await assert.rejects(f.act('approve', {}, f.actor))
  await assert.rejects(f.act('optIn'))
  await f.act('approve')
  await f.tick()
  await assert.rejects(f.act('optIn', { recipient: 'another' }))
  await assert.rejects(f.act('optIn', {}, f.actor))
  assert.deepEqual(f.sent, [])
  await f.act('optIn')
  await Promise.all([f.tick(), f.tick()])
  const r = (await f.show()).recent[0]
  assert.equal(r.status, 'failed')
  assert.equal(r.canRetry, true)
  assert.equal(inboxCount(f.db, f.owner, f.team).unread, 1)
  assert.deepEqual(f.sent, [{ id: r.id, recipient: 'person-31', template: 'mira.inbox' }])
  await f.tick()
  assert.equal(f.sent.length, 1)
  f.mode(1)
  const attempts = await Promise.allSettled([f.act('retry', { id: r.id }), f.act('retry', { id: r.id })])
  assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1)
  assert.deepEqual(f.sent[1], f.sent[0])
  assert.equal((await f.show()).recent[0].status, 'done')
  await f.tick()
  assert.equal(f.sent.length, 2)
  const log = f.db.db.prepare("SELECT body FROM logEvents WHERE json_extract(body,'$.source')='notice'").all()
  assert.equal(log.length, 2)
  assert.doesNotMatch(JSON.stringify([log, await f.show(), f.sent]), /不可发送|inert-test-notice-value/)
  assert.deepEqual((await f.show(f.actor)).recent, [])
})
test('未知送达不自动重发，渠道替换、事件已读和撤回同意均拦住重试', async (t) => {
  const f = setup(t)
  f.mode(2)
  await f.ready()
  f.run()
  await f.tick()
  const r = (await f.show()).recent[0]
  assert.equal(r.status, 'unknown')
  await f.tick()
  const board = inboxApi(f.db, f.owner, { team: f.team, op: 'list' }) as InboxBoard
  inboxApi(f.db, f.owner, { team: f.team, op: 'read', id: board.items.find((i) => i.unread)!.id })
  await assert.rejects(f.act('retry', { id: r.id }))
  f.run()
  process.env.MIRA_NOTICE_URL = 'https://notices.example.test/change'
  await f.tick()
  assert.equal((await f.show()).teamEnabled, false)
  await f.ready()
  await f.act('optOut')
  await f.tick()
  assert.equal(f.sent.length, 1)
  await f.act('optIn')
  await f.act('revoke')
  await f.tick()
  assert.equal(f.sent.length, 1)
  assert.equal(inboxCount(f.db, f.owner, f.team).unread, 1)
})
test('发送队列持久化后重新核对，撤回个人许可时在发出前终止', async (t) => {
  const f = setup(t)
  f.run()
  await f.ready()
  // Simulate a control flush yielding to a concurrent withdrawal, with no external connection.
  const db = f.db as any
  db.control = {
    info: () => ({ online: true }),
    flush: async () => {
      db.db.prepare('DELETE FROM noticeRoutes WHERE team=? AND user=?').run(f.team, f.owner)
    },
  }
  try {
    await f.tick()
  } finally {
    db.control = undefined
  }
  assert.equal((await f.show()).recent[0].status, 'blocked')
  assert.equal(f.sent.length, 0)
  assert.equal(inboxCount(f.db, f.owner, f.team).unread, 1)
})
