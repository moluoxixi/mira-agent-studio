import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { AppError } from '../../../src/domain/core.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { verificationApi } from '../../../src/modules/verification/verification.ts'
import type { WorkItem } from '@mira/domain/web'
import type { ResourceFile } from '@mira/contracts/files'

const denied = (e: unknown) => e instanceof AppError && e.status === 403
function fixture(t: TestContext) {
  const store = new Store(':memory:', () => [
    { id: 'local', name: '离线回归', context: 8192, ready: true, provider: 'local' },
  ])
  const user = store.onboard().user
  const [space, other] = store.profile(user).teams
  const team = space.id
  const agent = store.space(user, team).team.agents[0]
  let answer = '',
    calls = 0,
    system = ''
  const jobs = new Jobs(
    new Runtime(store, async (g) => {
      system = g.system
      calls++
      g.usage?.(9, 7)
      g.emit(answer)
      return { text: answer, tokens: 16 }
    }),
  )
  t.after(async () => {
    await jobs.close()
    store.db.close()
  })
  async function send(text: string, file: ResourceFile, reply: string) {
    answer = reply
    const { id } = jobs.start(user, { op: 'send', team, agent: agent.id, v: agent.live, text, files: [file] })
    jobs.pump()
    for (let i = 0; i < 200; i++) {
      const item = jobs.read(user, team, id)
      if (item.status === 'done') return item
      assert.notEqual(item.status, 'error', item.error)
      await wait(5)
    }
    throw Error('模拟聊天未完成')
  }
  function act(item: WorkItem, op: string, who = user, extras = {}) {
    return verificationApi(store, who, {
      op,
      id: item.id,
      runId: item.runId,
      at: item.dataVerification!.at,
      team,
      ...extras,
    })
  }
  function read(item: WorkItem) {
    return jobs.list(user, { op: 'list', team, session: item.session }).items.find((i) => i.id === item.id)!
  }
  function colleague() {
    const who = store.onboard().user
    const code = store.execute(user, { op: 'invite', team, role: 'member' })
    store.execute(who, { op: 'team.join', team, code })
    return who
  }
  return {
    store,
    user,
    team,
    other: other.id,
    jobs,
    send,
    act,
    read,
    colleague,
    calls: () => calls,
    system: () => system,
  }
}

function stock(n = 1000, negative = 253) {
  return {
    name: '盘库.csv',
    text:
      '商品编号,库存,单位\n' +
      Array.from(
        { length: n },
        (_, i) => 'ID' + String(i + 1).padStart(4, '0') + ',' + (i + 1 === negative ? -2 : 3) + ',盒',
      ).join('\n'),
  }
}
const question = '请逐行核对全表库存，找出所有负库存和行号。'
test('真实工作台 · 千行附件完整试算进入生成提示，错误回答拦截，更正复核不触发新模型或业务请求', async (t) => {
  const f = fixture(t)
  const item = await f.send(question, stock(), '全表正常，没有负库存。')
  assert.match(f.system(), /第 253 条数据.*ID0253.*-2盒/)
  assert.equal(item.dataVerification?.status, 'wrong')
  assert.equal(item.dataVerification?.tables[0].checked, 1000)
  assert.match(item.answer, /ID0253/)
  assert.doesNotMatch(item.answer, /全表正常/)
  assert.equal(f.read(item).dataVerification?.at, item.dataVerification?.at)
  assert.equal(item.verification?.status, 'wrong')
  assert.doesNotMatch(JSON.stringify(item.verification?.details), /ID0253|\d/)
  assert.throws(() => f.act(item, 'continue'), /没有可继续/)
  assert.throws(() => f.act(item, 'correct', f.user, { answer: '修改授权数据' }), /仅可使用原回答/)
  const updated = f.act(item, 'correct')
  assert.equal(updated.status, 'verified')
  const latest = f.read(item)
  assert.equal(latest.runId, item.runId)
  assert.equal(latest.dataVerification?.corrected, true)
  assert.equal(latest.verification?.status, 'verified')
  assert.match(latest.answer, /第 253 条数据.*ID0253.*-2盒/)
  assert.throws(() => f.act(item, 'correct'), /已更新/)
  assert.equal(f.calls(), 1)
  const quality = f.store.db
    .prepare("SELECT body FROM quality WHERE team=? AND kind='answer' AND id=?")
    .get(f.team, item.runId!)
  assert.deepEqual(
    JSON.parse(String(quality?.body)).decisions.map((d: { status: string }) => d.status),
    ['wrong', 'verified'],
  )
  assert.doesNotMatch(JSON.stringify(quality), /ID0253|盘库|全表正常|库存|本次核查/)
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM operations').get()?.n, 0)
  assert.doesNotMatch(JSON.stringify(f.store.state(f.user, f.team)), /ID0253|盘库|数据核对结果/)
})

test('真实工作台 · 续查仅用原快照，拒绝同团队其他账号、跨团队、撤权及删除后的访问', async (t) => {
  const f = fixture(t)
  const peer = f.colleague()
  const item = await f.send(question, stock(1040, 1020), '已核对全部数据，库存正常。')
  const prior = item.dataVerification!
  assert.equal(prior.canContinue, true)
  assert.deepEqual([prior.tables[0].checked, prior.tables[0].pending], [1000, 40])
  assert.doesNotMatch(item.answer, /库存正常/)
  assert.throws(() => f.act(item, 'continue', peer), denied)
  assert.throws(() => f.act(item, 'continue', f.user, { team: f.other }), denied)
  assert.throws(() => f.act(item, 'continue', f.user, { files: [stock(1)] }), /仅可使用原回答/)
  const team = f.store.space(f.user, f.team).team
  const original = structuredClone(team)
  team.members.find((m) => m.id === f.user)!.access = 'changed'
  f.store.write(team)
  assert.throws(() => f.act(item, 'continue'), denied)
  f.store.write(original)
  const resumed = f.act(item, 'continue')
  const latest = f.read(item)
  assert.equal(resumed.status, 'verified')
  assert.deepEqual(latest.dataVerification!.tables[0].ranges, [{ from: 1, to: 1040, state: 'checked' }])
  assert.equal(latest.dataVerification!.tables[0].totals[0].value, '3115')
  assert.equal(latest.dataVerification?.canContinue, false)
  assert.match(latest.answer, /ID1020/)
  assert.throws(() => f.act(item, 'continue'), /已更新/)
  assert.throws(() => f.act(latest, 'continue'), /没有可继续/)
  assert.equal(f.calls(), 1)
  f.jobs.update(f.user, { op: 'delete', team: f.team, session: item.session })
  assert.throws(() => f.act(latest, 'continue'), denied)
  assert.equal(f.store.db.prepare('SELECT 1 FROM jobs WHERE id=?').get(item.id), undefined)
})

test('真实工作台 · 数据格式错误永不重跑，续查后仍不可声称全表正常', async (t) => {
  const f = fixture(t),
    file = stock(1000, 997)
  const rows = file.text.split('\n')
  for (let i = 901; i <= 920; i++) rows[i] = rows[i].replace(',3,', ',缺值,')
  file.text = rows.join('\n')
  const item = await f.send(question, file, '所有数据都正常。')
  const stats = (j: WorkItem) => {
    const s = j.dataVerification!.tables[0]
    return [s.checked, s.failed, s.pending]
  }
  assert.deepEqual(stats(item), [900, 20, 80])
  assert.equal(item.dataVerification?.canContinue, true)
  f.act(item, 'continue')
  const final = f.read(item)
  assert.deepEqual(stats(final), [980, 20, 0])
  assert.equal(final.dataVerification?.canContinue, false)
  assert.notEqual(final.verification?.status, 'verified')
  assert.match(final.answer, /ID0997/)
  assert.throws(() => f.act(final, 'continue'), /没有可继续/)
  assert.throws(() => f.act(final, 'correct'), /原始资料不足/)
  assert.equal(f.calls(), 1)
})

test('真实工作台 · 同一 Excel 提取结果做全表扫描及指定 ID 查询，原记录仍限会话所有者', async (t) => {
  const f = fixture(t)
  const file = { name: '库存.xlsx', text: '【工作表 · 门店】\n' + stock().text.replaceAll(',', '\t') }
  const all = await f.send(question, file, '唯一异常为第 253 条数据，ID0253 库存 -2 盒。')
  assert.equal(all.dataVerification?.status, 'verified')
  assert.equal(all.dataVerification?.tables[0].checked, 1000)
  assert.match(f.system(), /可见工作表.*\n[\s\S]*ID0253.*-2盒/)
  const one = await f.send('只查 ID0253 的库存', file, 'ID0253 库存 -2 盒。')
  assert.equal(one.dataVerification?.status, 'verified')
  assert.deepEqual(one.dataVerification?.tables[0].ranges, [{ from: 253, to: 253, state: 'checked' }])
  assert.equal(one.dataVerification?.canContinue, false)
  const other = f.colleague()
  assert.deepEqual(f.jobs.list(other, { op: 'list', team: f.team, session: one.session }).items, [])
})

test('真实工作台 · 付款状态核对只标冲突项，清除原始资料访问权后报告隐藏且不能更正', async (t) => {
  const f = fixture(t)
  const file = {
    name: '单据.json',
    text: JSON.stringify({ orderId: 'ORD-31', receipt: 'REC-7', amount: 5800, paid: false }),
  }
  const item = await f.send('核对订单 ORD-31 金额和付款状态', file, '订单 ORD-31 金额 5,800 元，已付款。')
  assert.deepEqual(
    item.dataVerification?.checks.filter((c) => c.status === 'wrong').map((c) => c.field),
    ['付款状态'],
  )
  assert.doesNotMatch(item.answer, /已付款/)
  assert.match(item.answer, /未付款/)
  const row = f.store.db.prepare('SELECT body FROM jobs WHERE id=?').get(item.id)!
  const j = JSON.parse(String(row.body))
  j.resourceStamp = 'withdrawn'
  f.store.db.prepare('UPDATE jobs SET body=? WHERE id=?').run(JSON.stringify(j), item.id)
  const hidden = f.read(item)
  assert.equal(hidden.withheld, true)
  assert.doesNotMatch(JSON.stringify(hidden), /REC-7|ORD-31|5800|数据核对结果|未付款|已付款/)
  assert.throws(() => f.act(item, 'correct'), denied)
  assert.equal(f.calls(), 1)
})
