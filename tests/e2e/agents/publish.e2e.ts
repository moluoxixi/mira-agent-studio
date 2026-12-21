import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import { randomInt } from 'node:crypto'
import type { Space } from '@mira/domain/types'
import type { WorkItem } from '@mira/domain/web'
import { application } from '../../../apps/api/src/bootstrap/http.ts'
import { Store } from '../../../apps/api/src/infrastructure/storage/store.ts'

// Interactive by design. The selected browser must load the built workbench and
// perform the writes. The test only supplies deterministic inference and reads
// the resulting events and records from its own private, in-memory database.
test('浏览器 · 从创建、绑定、试跑和发布到使用同一版本完成对话', { timeout: 15 * 60_000 }, async (t) => {
  const name = '交接助手' + randomInt(1000, 10000)
  const reply = '已将明早十点的盘点安排交给林岚。'
  const store = new Store(':memory:', () => [
    { id: 'local', provider: 'local', name: '验收模型', context: 8192, ready: true },
  ])
  const traffic: string[] = []
  const server = await application(store, {
    generate: async (g) => {
      g.emit(reply.slice(0, 6))
      g.emit(reply.slice(6))
      return { text: reply, tokens: 18 }
    },
    log({ method, route, status }) {
      if (status === 200) traffic.push(method + ' ' + route)
    },
  })
  t.after(async () => {
    try {
      await server.dispose()
    } finally {
      store.db.close()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  console.log('在浏览器打开 http://127.0.0.1:' + (server.address() as AddressInfo).port + '/#agents')
  console.log(
    '请在「门店运营团队」新建「' +
      name +
      '」，填写 Soul 正文，选择验收模型，绑定一项已有 Skill，保存并试跑。',
  )
  console.log('发布后到对话工作台选择该版本，发送「明早十点谁盘点？」。15 分钟内未完成将失败。')
  const spaces = store.db.prepare('SELECT body FROM spaces')
  const jobs = store.db.prepare(
    "SELECT body FROM jobs WHERE status='done' AND json_extract(body,'$.agent')=? ORDER BY rowid DESC",
  )
  const observed = new Set<string>()
  function milestone(step: string) {
    if (observed.has(step)) return
    observed.add(step)
    console.log('已核对 ' + step)
  }
  while (!t.signal.aborted) {
    await wait(250, undefined, { signal: t.signal })
    const team = spaces
      .all()
      .map((r) => JSON.parse(String(r.body)) as Space)
      .find((x) => x.agents.some((a) => a.draft.name === name))
    if (!team) continue
    const agent = team.agents.find((a) => a.draft.name === name)!
    if (!agent.draft.skills.length) continue
    milestone('草稿与技能绑定')
    const runs = store.runs(team.id).filter((r) => r.agentId === agent.id && r.status === 'done')
    const trial = runs.find((r) => !r.v && r.rev === agent.rev)
    if (!trial) continue
    milestone('当前草稿试跑完成')
    const live = agent.releases.find((r) => r.v === agent.live)
    if (!live) continue
    assert.equal(live.config.name, name)
    assert.deepEqual(live.config.skills, agent.draft.skills)
    assert.ok(live.at >= trial.at)
    milestone('发布版本保留了试跑的技能')
    const item = jobs
      .all(agent.id)
      .map((r) => JSON.parse(String(r.body)) as WorkItem)
      .find((job) => job.v === live.v && job.text.includes('盘点'))
    if (!item) continue
    assert.equal(item.owner, trial.user)
    assert.equal(item.answer, reply)
    assert.ok(runs.some((r) => r.job === item.id && r.v === live.v))
    assert.ok(traffic.includes('GET *'))
    for (const route of ['/api/start', '/api/action', '/api/run', '/api/jobs'])
      assert.ok(traffic.includes('POST ' + route), route)
    assert.ok(traffic.filter((r) => r === 'POST /api/action').length >= 2)
    milestone('同一账号使用已发布版本获得完整回复')
    return
  }
  assert.fail('浏览器流程未完成')
})
