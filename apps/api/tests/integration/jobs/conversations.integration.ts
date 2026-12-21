import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { itemRevision } from '@mira/domain/web'
import { denied, fixture } from '../../helpers/workspace.ts'

test('对话与附件仅对本人可见，幂等提交、连续追问、重命名、置顶和删除', async (t) => {
  const { jobs, team, user, invite, send, received, finish, state } = fixture(t)
  const publisher = invite('publisher'),
    reader = invite('member')
  const j = send(
    { text: '私人问题', files: [{ name: '记录.txt', text: '交接附件原文' }], nonce: '同一次发送' },
    reader,
  )
  assert.deepEqual(send({ text: '私人问题', nonce: '同一次发送' }, reader), j)
  assert.throws(() => jobs.read(publisher, team, j.id), denied)
  const result = await finish(j.id, reader)
  assert.equal(result.status, 'done')
  assert.match(received[0].system, /交接附件原文/)
  assert.deepEqual(result.sources, ['记录.txt'])
  assert.doesNotMatch(JSON.stringify(state(user)), /私人问题|交接附件原文/)
  assert.doesNotMatch(
    JSON.stringify(jobs.list(publisher, { team, op: 'list', session: j.session })),
    /私人问题|记录.txt|交接附件原文/,
  )
  assert.throws(() => send({ session: j.session }, publisher), denied)
  assert.throws(() => jobs.update(publisher, { op: 'rename', team, session: j.session, title: 'a' }), denied)
  jobs.update(reader, { op: 'rename', team, session: j.session, title: '我的记录' })
  jobs.update(reader, { op: 'pin', team, session: j.session })
  const next = send({ session: j.session, text: '请再短一点' }, reader)
  await finish(next.id, reader)
  assert.deepEqual(
    received[1].history.map((m) => m.text),
    ['私人问题', result.answer],
  )
  const list = jobs.list(reader, { team, op: 'list', session: j.session })
  assert.equal(list.conversations[0].title, '我的记录')
  assert.equal(list.jobs.find((item) => item.id === j.id)?.title, '私人问题')
  assert.equal(list.jobs.find((item) => item.id === next.id)?.title, '请再短一点')
  assert.equal(list.conversations[0].pinned, true)
  assert.equal(list.items.length, 2)
  jobs.update(reader, { op: 'delete', session: j.session, team })
  assert.equal(jobs.list(reader, { team, op: 'list' }).conversations.length, 0)
  assert.throws(() => jobs.read(reader, team, j.id))
  assert.ok(state().runs.length === 2)
})

test('任务标题按本轮问题生成，摘要不截断字符、不会向审批人返回私人问题', (t) => {
  const { invite, send, jobs, user, team } = fixture(t)
  const member = invite('member')
  const privateTitle = '首段说明' + '😀'.repeat(90)
  const job = send({ text: privateTitle, approval: true }, member)
  const own = jobs.list(member, { op: 'list', team }).jobs.find((item) => item.id === job.id)
  assert.equal(own?.title, '首段说明' + '😀'.repeat(60) + '…')
  const review = jobs.list(user, { op: 'list', team }).approvals.find((item) => item.id === job.id)
  assert.ok(review)
  assert.doesNotMatch(JSON.stringify(review), /首段说明|😀/)
})

test('同一提交编号只接受原对话、原预约与原审批要求，改期不改变首次提交的依据', (t) => {
  const { jobs, team, user, send, invite } = fixture(t)
  invite('publisher')
  const original = { nonce: 'schedule', due: Date.now() + 60000 }
  const scheduled = send(original)
  const changed = original.due + 60000
  jobs.update(user, { op: 'reschedule', team, id: scheduled.id, due: changed })
  assert.deepEqual(send(original), scheduled)
  for (const patch of [{ due: changed }, { due: undefined }, { approval: true }, { session: 'other' }]) {
    assert.throws(() => send({ ...original, ...patch }), /请求编号/)
  }
  const request = { nonce: 'review', approval: true, reason: '请复核交接' }
  const pending = send(request)
  assert.deepEqual(send({ ...request, reason: ' 请复核交接 ' }), pending)
  assert.throws(() => send({ ...request, reason: '不需要复核' }), /请求编号/)
  assert.throws(() => send({ nonce: request.nonce }), /请求编号/)
  const list = jobs.list(user, { op: 'list', team, session: scheduled.session })
  assert.equal(list.jobs.length, 2)
  assert.equal(list.items[0].due, changed)
  assert.ok(!('submissionStamp' in list.items[0]))
})

test('定时任务到点执行，支持调整、取消和重试，旧版本不能重放', async (t) => {
  const { team, user, send, finish, jobs, a, act } = fixture(t)
  const job = send({ due: Date.now() + 86400000 })
  jobs.pump()
  assert.equal(jobs.read(user, team, job.id).status, 'scheduled')
  assert.throws(() => jobs.update(user, { op: 'delete', team, session: job.session }), /未完成/)
  jobs.update(user, { op: 'reschedule', team, id: job.id, due: Date.now() + 30 })
  await wait(35)
  assert.equal((await finish(job.id)).status, 'done')
  const b = send({ due: Date.now() + 50000 })
  jobs.update(user, { op: 'cancel', team, id: b.id })
  assert.equal(jobs.read(user, team, b.id).status, 'cancelled')
  jobs.update(user, { op: 'retry', team, id: b.id })
  const retry = await finish(b.id)
  assert.equal(retry.status, 'done')
  assert.equal(retry.attempt, 2)
  const old = send()
  act({ op: 'agent.publish', id: a.id, rev: a.rev, note: '新版本', audience: 'team', members: [] })
  assert.equal((await finish(old.id)).status, 'error')
  assert.throws(() => send({ v: 2, session: old.session }), denied)
  assert.throws(() => jobs.update(user, { op: 'retry', team, id: old.id }), /版本/)
})

test('重启恢复中断任务，用户停止正在生成的回答后不被迟到的结果覆盖', async (t) => {
  const { jobs, team, user, send, db } = fixture(t, async (g) => {
    await wait(1000, undefined, { signal: g.signal })
    return { text: '迟到结果', tokens: 1 }
  })
  const a = send()
  jobs.pump()
  assert.equal(jobs.read(user, team, a.id).status, 'running')
  jobs.update(user, { op: 'cancel', team, id: a.id })
  await wait(20)
  assert.equal(jobs.read(user, team, a.id).status, 'cancelled')
  assert.equal(db.runs(team)[0].status, 'cancelled')
  const b = send()
  db.db
    .prepare("UPDATE jobs SET status='running',body=json_set(body,'$.status','running') WHERE id=?")
    .run(b.id)
  jobs.startWorker()
  assert.equal(jobs.read(user, team, b.id).status, 'paused')
  jobs.update(user, { op: 'resume', id: b.id, team })
  jobs.pump()
  await jobs.close()
  assert.equal(jobs.read(user, team, b.id).status, 'paused')
})

test('搜索历史可以命中回答，只返回当前账号有权查看的私有记录', async (t) => {
  const { team, jobs, invite, user, send, finish } = fixture(t)
  const second = invite('publisher')
  const j = send({ text: '晚班交接' })
  await finish(j.id)
  const find = (as: string) => jobs.list(as, { op: 'list', team, search: '已处理' }).conversations
  assert.match(find(user)[0].match!, /已处理 晚班交接/)
  assert.ok(!find(second).length)
})

test('长附件按本轮问题匹配，保留表头和实际节选，原文不进入团队知识库', async (t) => {
  const { db, send, received, finish, team, state } = fixture(t)
  const items = Array.from({ length: 2000 }, (_, i) =>
    i === 416 ? 'B8395\t杏仁饼\t37' : 'A' + i + '\t测试行\t18',
  )
  const sheet = '【工作表 · 商品】\n商品编码\t名称\t库存\n' + items.join('\n')
  const j = send({ text: '商品B8395的库存是多少？', files: [{ name: '库存.xlsx', text: sheet }] })
  const item = await finish(j.id)
  assert.equal(item.status, 'done')
  assert.match(received[0].system, /杏仁饼/)
  assert.match(received[0].system, /商品编码/)
  assert.doesNotMatch(received[0].system, /A1999/)
  assert.match(item.evidence?.[0].text || '', /B8395\t杏仁饼\t37/)
  assert.equal(item.files[0].text, sheet)
  assert.doesNotMatch(JSON.stringify(state()), /杏仁饼/)
  assert.equal(db.db.prepare('select count(*) as n from passages where team=?').get(team)?.n, 0)
  const long = '首段\n' + '普通段落。'.repeat(1200) + '中段' + '普通段落。'.repeat(1200) + '末段'
  const j2 = send({ text: '总结内容', files: [{ name: '长说明.txt', text: long }] })
  const summary = await finish(j2.id)
  assert.match(received[1].system, /首段.*中段.*末段/)
  assert.ok(summary.evidence?.[0].text && summary.evidence[0].text.length <= 3600)
})

test('工作台轮询只回传改变的消息，评价、删除和撤权同步生效', async (t) => {
  const { invite, send, finish, jobs, team, act, state, db } = fixture(t)
  const user = invite('member')
  const stamp = state(user).stamp
  assert.equal(db.sync(user, team, stamp).changed, false)
  const first = send({ files: [{ name: '大文件.txt', text: '文档'.repeat(2000) }] }, user)
  const item = await finish(first.id, user)
  const query = { op: 'list', team, session: first.session, known: { [item.id]: itemRevision(item) } }
  const current = jobs.list(user, query)
  assert.deepEqual(current.order, [first.id])
  assert.deepEqual(current.items, [])
  assert.doesNotMatch(JSON.stringify(current), /大文件|文档/)
  act({ op: 'rating', id: item.runId, rating: 'good' }, user)
  const rated = jobs.list(user, query).items[0]
  assert.equal(rated.rating, 'good')
  const next = send({ text: '继续', session: first.session, approval: true }, user)
  assert.equal(db.sync(user, team, stamp).changed, true)
  const update = jobs.list(user, { ...query, known: { [item.id]: itemRevision(rated) } })
  assert.deepEqual(update.order, [first.id, next.id])
  assert.equal(update.items.length, 1)
  jobs.update(user, { op: 'cancel', team, id: next.id })
  jobs.update(user, { op: 'delete', team, session: first.session })
  assert.deepEqual(jobs.list(user, query).order, [])
  act({ op: 'member.remove', id: user })
  assert.throws(() => db.sync(user, team, stamp), denied)
  assert.throws(() => jobs.list(user, query), denied)
})

test('定时、审批、重试和新任务共用账号的同时待办上限，重复提交不重复占用', (t) => {
  const { team, user, jobs, send, invite } = fixture(t)
  assert.throws(() => send({ approval: true }), /审批资格|审批人/)
  invite('publisher')
  const old = send()
  jobs.update(user, { op: 'cancel', team, id: old.id })
  const reserved = send({ nonce: 'retry-request', approval: true })
  const remaining = Array.from({ length: 49 }, () => send({ due: Date.now() + 60000 }))
  assert.deepEqual(send({ nonce: 'retry-request', approval: true }), reserved)
  assert.throws(() => send(), /50 项/)
  assert.throws(() => jobs.update(user, { op: 'retry', team, id: old.id }), /50 项/)
  jobs.update(user, { op: 'cancel', team, id: remaining[0].id })
  jobs.update(user, { op: 'retry', team, id: old.id })
  assert.equal(jobs.read(user, team, old.id).attempt, 2)
})
