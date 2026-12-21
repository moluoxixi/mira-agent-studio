import { confirmEmployeeTrial } from '../helpers/employee-trial.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { randomBytes } from 'node:crypto'
import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3'
import { Client } from 'pg'
import { Lab, secret, until } from './engine.ts'
import { central } from './storage.ts'
import { launch } from './web.ts'
import { emptyConfig } from '@mira/domain/types'
import { eventPage } from '../../apps/api/src/modules/jobs/job-events.ts'
import { openStorage } from '../../apps/api/src/infrastructure/storage/storage.ts'

test(
  '中心存储 → BullMQ 定时任务 → 审批 → 独立 Qwen，重启重建知识索引、恢复对话、密文和删除回收',
  { timeout: 300000 },
  async (t) => {
    const lab = new Lab(t)
    const { pg, cache, bucket, client, env } = await central(lab)
    const sql = new Client({
      host: '127.0.0.1',
      port: pg.port(5432),
      user: 'mira',
      database: 'mira',
      password: pg.password,
    })
    await sql.connect()
    sql.on('error', () => {})
    lab.after(() => sql.end())
    const keys = async () =>
      (await client.send(new ListObjectsV2Command({ Bucket: bucket }))).Contents?.map((o) => o.Key!) || []
    const web = await launch(lab, { db: await openStorage(lab.root) })
    const { db, team, admin } = web
    assert.ok(!existsSync(join(lab.root, 'mira.sqlite')))
    await assert.rejects(openStorage(lab.root), /已经有 Mira 实例/)
    const { call, act, state, job } = web.api(team)
    const detail = await call('platform', { op: 'list' })
    assert.ok(detail.storage.online && detail.storage.objects && detail.queue.online)
    const key = secret(),
      marker = '质检-' + secret().slice(0, 8)
    const connection = await act({
      op: 'connector.save',
      name: '对账资料',
      kind: 'mcp',
      url: 'https://demo.example.test/mcp',
      key,
    })
    const kb = await act({ op: 'kb.create', name: '验收手册' })
    const doc = await act({
      op: 'kb.save',
      id: kb,
      name: '交接记录',
      content: marker + ' 的本次交接号码为 6913。请保留本次交接号码。',
    })
    const s = (await state()).team.services.find((o) => o.id === kb)!
    const config = {
      ...emptyConfig('local'),
      name: '交接助手',
      prompt: '请按资料抄写交接号码，只输出数字。',
      services: [{ id: kb, caps: s.allowed }],
    }
    const agent = await act({ op: 'agent.save', config })
    await act({ op: 'agent.publish', id: agent, rev: 1, note: '首次上线', audience: 'team' })
    const files = [{ name: '交接.txt', text: marker + ' 本次交接号码为 6913。' }]
    const task = {
      op: 'send',
      text: '本次交接号码是什么？',
      agent,
      v: 1,
      nonce: secret(),
      files,
      approval: true,
      due: Date.now() + 1800,
    }
    const reviewer = web.api(team, db.onboard())
    await reviewer.act({ op: 'team.join', code: await act({ op: 'invite', role: 'publisher' }) })
    const [a, b] = await Promise.all([call('jobs', task), call('jobs', task)])
    assert.deepEqual(a, b)
    assert.equal((await call('jobs', { op: 'list', session: a.session })).items[0].status, 'approval')
    await call('jobs', { op: 'approve', id: a.id }, 403)
    await reviewer.call('jobs', { op: 'approve', id: a.id })
    assert.equal((await call('jobs', { op: 'list', session: a.session })).items[0].status, 'scheduled')
    assert.equal(web.dispatcher!.info().delivered, 0)
    const result = await job(a)
    assert.equal(result.status, 'done', result.error)
    assert.match(result.answer, /6913/)
    assert.deepEqual(result.files, files)
    assert.ok(db.runs(team)[0].isolation?.harnessCompleted)
    assert.equal(db.runs(team).length, 1)
    assert.equal(web.dispatcher!.info().delivered, 1)
    const history = eventPage(db.db, result, 0, 100)
    assert.equal(history.events.at(-1)?.type, 'done')
    assert.ok(
      ['created', 'approval', 'approved', 'scheduled', 'started', 'run', 'modelResult', 'released'].every(
        (type) => history.events.some((e) => e.type === type),
      ),
    )
    assert.doesNotMatch(JSON.stringify(history.events), /6913|交接助手/)
    assert.equal(db.db.prepare('SELECT until FROM jobLeases WHERE job=?').get(a.id)?.until, 0)
    const objects = await keys()
    assert.equal(objects.length, 2)
    for (const Key of objects) {
      assert.ok(!Key.includes(team) && !Key.includes(marker) && !Key.includes(doc))
      const obj = await client.send(new GetObjectCommand({ Bucket: bucket, Key }))
      const bytes = Buffer.from(await obj.Body!.transformToByteArray())
      assert.ok(
        bytes.length > 32 && !bytes.includes(marker) && !bytes.includes('6913') && !bytes.includes(key),
      )
    }
    const records = (await sql.query('SELECT relation,payload,object_key FROM mira_records')).rows
    assert.ok(records.length >= 12)
    assert.equal(records.filter((r) => r.object_key).length, 2)
    for (const record of records)
      for (const secret of [admin.token, key, marker, '6913', '交接助手'])
        assert.ok(!record.payload.includes(secret))
    assert.equal((await sql.query('SELECT * FROM mira_object_gc')).rowCount, 0)
    const pending = await call('jobs', { op: 'send', agent, v: 1, text: '等待审批后执行', approval: true })
    await web.stop()
    process.env.MIRA_MASTER_KEY = randomBytes(32).toString('base64')
    await assert.rejects(openStorage(lab.root), /密钥或对象存储/)
    process.env.MIRA_MASTER_KEY = env.MIRA_MASTER_KEY
    const next = await launch(lab, { db: await openStorage(lab.root), admin })
    const api = next.api(team)
    assert.equal(next.db.session(admin.token), admin.user)
    assert.ok(next.db.registry.get(team, connection)?.key === key)
    assert.equal(next.db.runs(team).length, 1)
    const original = await api.job(a)
    assert.deepEqual(original.files, files)
    assert.deepEqual(eventPage(next.db.db, original, 0, 100), history)
    assert.equal(next.db.db.prepare('SELECT epoch FROM jobLeases WHERE job=?').get(a.id)?.epoch, 1)
    assert.equal(original.answer, result.answer)
    const recall = await api.call('knowledge', { op: 'search', id: kb, question: '本次交接号码' })
    assert.ok(recall.some((r: any) => r.text.includes(marker)))
    assert.equal(
      (await api.call('jobs', { op: 'list', session: pending.session })).items[0].status,
      'approval',
    )
    await api.call('jobs', { op: 'cancel', id: pending.id })
    await api.call('jobs', { op: 'delete', session: a.session })
    assert.equal((await keys()).length, 1)
    await api.act({ op: 'kb.remove', id: kb, doc: s.documents![0].id, v: 1 })
    assert.equal((await keys()).length, 0)
    assert.equal((await sql.query('SELECT * FROM mira_object_gc')).rowCount, 0)
    assert.equal(next.dispatcher!.info().delivered, 0)
    await cache.remove()
    await until('队列断开', async () => !next.dispatcher!.info().online, 10000)
    const waiting = await api.call('jobs', {
      op: 'send',
      agent: (await api.state()).team.agents.find((a) => a.live && a.id !== agent)!.id,
      v: 1,
      text: '队列离线时不可直接执行',
    })
    await delay(1200)
    assert.equal((await api.call('jobs', { op: 'list', session: waiting.session })).items[0].status, 'queued')
    await api.call('jobs', { op: 'cancel', id: waiting.id })
    assert.equal(next.db.runs(team).length, 1)
    await pg.remove()
    await until('中心存储断开', async () => !next.db.control!.info().online, 10000)
    await api.call('state', {}, 503)
    await api.call('action', { op: 'kb.create', name: '无法写入' }, 503)
    assert.ok(!existsSync(join(lab.root, 'mira.sqlite')))
    await next.stop()
  },
)

test(
  '数字员工通过 Web、PostgreSQL 与 BullMQ 办理事项，重启保留岗位记忆、计划与加密结果',
  { timeout: 300000 },
  async (t) => {
    const lab = new Lab(t)
    const { pg } = await central(lab)
    const sql = new Client({
      host: '127.0.0.1',
      port: pg.port(5432),
      user: 'mira',
      database: 'mira',
      password: pg.password,
    })
    await sql.connect()
    sql.on('error', () => {})
    lab.after(() => sql.end())
    const first = await launch(lab, { db: await openStorage(lab.root) })
    const { team, admin } = first
    const api = first.api(team)
    const actor = await api.state()
    const agent = await api.act({
      op: 'agent.save',
      config: {
        ...emptyConfig('local'),
        name: '值班核对',
        prompt: '按岗位记忆返回交接批次号，只输出四位数字。',
      },
    })
    await api.act({ op: 'agent.publish', id: agent, rev: 1, note: '交接试岗', audience: 'team' })
    const profile = {
      op: 'profile',
      name: '小勤',
      department: '运营',
      title: '值班',
      duties: '按岗位记录核对交接事实。',
      manager: actor.me.id,
      agents: [agent],
    }
    await api.call('staff', { ...profile, stamp: actor.staffStamp }, 409)
    const { id: staff } = await api.call('staff', { ...profile, stamp: (await api.state()).staffStamp })
    const trial = await confirmEmployeeTrial((x) => api.call('staff', x), staff, agent)
    await api.call('staff', { op: 'status', staff, rev: 1, status: 'active' })
    const reviewer = first.api(team, first.db.onboard())
    await reviewer.act({ op: 'team.join', code: await api.act({ op: 'invite', role: 'publisher' }) })
    const marker = '交接标记-' + secret().slice(0, 10)
    await api.call('staff', {
      op: 'remember',
      staff,
      lane: 'post',
      text: '本周交接批次号为 4628。' + marker,
      pinned: true,
    })
    const time = new Date(Date.now() + 14 * 3600000).toISOString().slice(11, 16)
    const { id: plan } = await api.call('staff', {
      op: 'plan',
      staff,
      title: '日检',
      agent,
      text: '核对班次',
      repeat: 'daily',
      time,
      hours: 8,
    })
    const request = {
      op: 'create',
      staff,
      lane: 'post',
      title: '核对本周批次',
      text: '本周交接批次号是多少？只回答数字。',
      agent,
      nonce: secret(),
      deadline: Date.now() + 600000,
    }
    const [{ id }, repeat] = await Promise.all([api.call('staff', request), api.call('staff', request)])
    assert.equal(id, repeat.id)
    const read = { op: 'detail', staff, id }
    const c = await until(
      '数字员工隔离运行',
      async () => {
        const value = await api.call('staff', read)
        return value.status !== 'working' ? value : undefined
      },
      155000,
      250,
    )
    assert.equal(c.status, 'review', c.outputs[0]?.error)
    assert.match(c.outputs[0].answer, /4628/)
    assert.equal(first.dispatcher!.info().delivered, 2)
    const [run] = first.db.runs(team)
    assert.equal(run.staffCase, id)
    assert.equal(run.user, staff)
    assert.ok(
      run.isolation?.harnessCompleted && run.isolation.policyChecked && run.isolation.state === 'released',
    )
    await api.call('staff', {
      op: 'wait',
      staff,
      id,
      rev: c.rev,
      remindAt: Date.now() + 3600000,
      note: '待回执',
    })
    const pending = { ...request, nonce: secret(), title: '次日跟进', approval: true, reason: '待人工审核' }
    const nextCase = await api.call('staff', pending)
    const outsider = first.db.onboard()
    await first.api(team, outsider).call('staff', read, 403)
    const rows = (
      await sql.query(
        "SELECT relation,payload FROM mira_records WHERE relation IN ('staffCases','staffMemories','staffPlans')",
      )
    ).rows
    assert.equal(rows.length, 5)
    for (const r of rows)
      for (const term of [marker, '日检', '批次号', '待回执']) assert.ok(!r.payload.includes(term))
    await first.stop()
    const second = await launch(lab, { db: await openStorage(lab.root), admin })
    const again = second.api(team)
    const board = await again.call('staff', { op: 'board', staff })
    assert.equal(board.cases.length, 2)
    assert.equal(board.trials.length, 1)
    assert.ok(board.trials.some((item: { id: string }) => item.id === trial))
    assert.equal(board.plans[0].id, plan)
    assert.equal(board.plans[0].active, true)
    assert.ok(board.memories[0].text.includes(marker))
    const detail = await again.call('staff', read)
    assert.equal(detail.status, 'waiting')
    assert.equal(detail.outputs[0].answer, c.outputs[0].answer)
    assert.equal(detail.events.at(-1).note, '待回执')
    assert.deepEqual(await again.call('staff', pending), nextCase)
    const waiting = await again.call('staff', { ...read, id: nextCase.id })
    assert.equal(waiting.jobStatus, 'approval')
    await again.call('jobs', { op: 'approve', id: waiting.job }, 403)
    await again.call('staff', { op: 'status', staff, status: 'paused', rev: 2 })
    const handover = await again.call('staff', { op: 'board', staff })
    assert.ok(
      handover.cases
        .filter((c: { id: string }) => c.id !== trial)
        .every((c: { status: string }) => c.status === 'human'),
    )
    assert.equal(handover.plans[0].active, false)
    assert.equal(second.db.runs(team).length, 2)
    assert.equal(second.dispatcher!.info().delivered, 0)
    assert.ok(!existsSync(join(lab.root, 'mira.sqlite')))
    await second.stop()
  },
)
