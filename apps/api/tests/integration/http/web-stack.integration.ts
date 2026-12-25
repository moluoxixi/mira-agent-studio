import { egressApi } from '../../../src/modules/connections/egress.ts'
import { allowDestination } from '../../../../../tests/fixtures/allow-destination.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { emptyConfig } from '@mira/domain/types'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
}
async function close(server: Server) {
  await new Promise<void>((done) => server.close(() => done()))
}

test(
  '外部 A2A 子任务按原编号续查，独立取消、父任务停止和回执丢失可分别核对',
  { timeout: 23000 },
  async (t) => {
    let base = '',
      mode: 'working' | 'interrupted' | 'completed' = 'working',
      confirm = true
    let messages = 0,
      cancels = 0,
      gets = 0
    const peer = createServer(async (req, res) => {
      let raw = ''
      for await (const chunk of req) raw += chunk
      res.setHeader('Content-Type', 'application/json')
      if (req.method === 'GET')
        return res.end(
          JSON.stringify({
            name: '采购复核',
            version: '1.0.0',
            defaultInputModes: ['text/plain'],
            defaultOutputModes: ['text/plain'],
            supportedInterfaces: [
              { url: base + '/peer', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
            ],
          }),
        )
      const body = JSON.parse(raw)
      const reply = (result: object) => res.end(JSON.stringify({ id: body.id, jsonrpc: '2.0', result }))
      const task = (status: string) => ({
        id: 'external-123',
        contextId: 'review',
        status: { state: 'TASK_STATE_' + status },
        artifacts: status === 'COMPLETED' ? [{ artifactId: 'report', parts: [{ text: '复核通过' }] }] : [],
      })
      if (body.method === 'SendMessage') {
        messages++
        return reply({ task: task(mode === 'interrupted' ? 'INPUT_REQUIRED' : 'WORKING') })
      }
      assert.equal(body.params.id, 'external-123')
      if (body.method === 'CancelTask') {
        cancels++
        if (!confirm) {
          res.writeHead(503)
          res.end()
          return
        }
        return reply(task('CANCELED'))
      }
      gets++
      return reply(task(mode === 'completed' ? 'COMPLETED' : 'WORKING'))
    })
    base = await listen(peer)
    const db = new Store(':memory:', () => [
      { id: 'local', name: '本机', provider: 'local', ready: true, context: 8192 },
    ])
    const owner = db.onboard().user,
      other = db.onboard().user,
      team = db.profile(owner).teams[0].id
    const { Jobs } = await import('../../../src/modules/jobs/jobs.ts')
    const { Runtime } = await import('../../../src/modules/runtime/runtime.ts')
    const jobs = new Jobs(
      new Runtime(db, async (g) => ({ text: g.system.includes('复核通过') ? '已核实' : '未知', tokens: 12 })),
    )
    t.after(async () => {
      await jobs.close()
      db.db.close()
      await close(peer)
    })
    const peerId = String(
      db.execute(owner, { team, op: 'connector.save', name: '复核伙伴', kind: 'a2a', url: base + '/peer' }),
    )
    const v = db.space(owner, team).team.directory!.find((d) => d.id === peerId)!.v
    const config = {
      ...emptyConfig('local'),
      name: '审核人',
      prompt: '复核答复',
      links: [{ id: peerId, v, brief: '法务复核' }],
    }
    const agent = String(db.execute(owner, { team, op: 'agent.save', config }))
    db.execute(owner, { team, op: 'agent.publish', id: agent, rev: 1, note: '复核', audience: 'team' })
    await allowDestination((x) => egressApi(db, owner, { team, ...x }), peerId, 'peer', [agent])
    const submit = () => {
      const j = jobs.start(owner, { team, op: 'send', text: '核对字段', agent, v: 1 })
      jobs.pump()
      return j.id
    }
    const lookup = async (id: string, check: (j: import('@mira/domain/web').WorkItem) => boolean) => {
      for (let i = 0; i < 350; i++) {
        const value = jobs.read(owner, team, id)
        if (check(value)) return value
        await delay(10)
      }
      assert.fail('未收到预期状态 ' + JSON.stringify(jobs.read(owner, team, id).progress))
    }
    const ready = async (id: string) => {
      const state = await lookup(id, (j) => !!j.progress?.steps[0]?.remoteId || j.status === 'error')
      assert.equal(state.progress?.steps[0].remoteId, 'external-123', state.error)
      const task = state.progress!.steps[0].id
      assert.throws(() => jobs.task(other, { team, op: 'task', id, task }))
      return task
    }
    let id = submit()
    const task = await ready(id)
    const snapshot = () => jobs.task(owner, { op: 'task', team, id, task }) as any
    assert.equal(snapshot().metadata.parentTaskId, id)
    assert.equal(snapshot().status.state, 'TASK_STATE_WORKING')
    jobs.update(owner, { op: 'cancelChild', team, id, task })
    const error = await lookup(id, (j) => j.status === 'error')
    assert.match(error.error!, /子任务已取消/)
    assert.equal(snapshot().status.state, 'TASK_STATE_CANCELED')
    assert.equal(cancels, 1)
    confirm = false
    id = submit()
    const unconfirmed = await ready(id)
    jobs.update(owner, { op: 'cancel', team, id })
    await lookup(
      id,
      (j) =>
        j.status === 'cancelled' &&
        j.progress?.steps[0].status === 'pending' &&
        cancels === 2 &&
        !jobs.runtime.busy(owner),
    )
    assert.equal(jobs.read(owner, team, id).progress?.steps[0].status, 'pending')
    confirm = true
    jobs.update(owner, { op: 'verifyCancel', team, id, task: unconfirmed })
    await lookup(id, (j) => j.progress?.steps[0].status === 'cancelled')
    assert.equal(cancels, 3)
    mode = 'interrupted'
    id = submit()
    await lookup(id, (j) => j.status === 'paused')
    assert.equal(messages, 3)
    mode = 'completed'
    jobs.update(owner, { op: 'resume', team, id })
    jobs.pump()
    const done = await lookup(id, (j) => j.status === 'done' || j.status === 'error')
    assert.equal(done.answer, '已核实', done.error)
    assert.equal(messages, 3)
    assert.ok(gets >= 2)
    mode = 'interrupted'
    id = submit()
    await lookup(id, (j) => j.status === 'paused')
    jobs.update(owner, { op: 'cancel', id, team })
    await lookup(id, (j) => j.progress?.steps[0].status === 'cancelled')
    assert.equal(cancels, 4)
    assert.equal(messages, 4)
    id = submit()
    const hold = await lookup(id, (j) => j.status === 'paused')
    const waiting = hold.progress!.steps[0].id
    assert.equal(
      (jobs.task(owner, { op: 'task', team, id, task: waiting }) as any).status.state,
      'TASK_STATE_INPUT_REQUIRED',
    )
    jobs.update(owner, { op: 'cancelChild', team, id, task: waiting })
    await lookup(id, (j) => j.status === 'error' && j.progress?.steps[0].status === 'cancelled')
    assert.equal(cancels, 5)
    assert.equal(messages, 5)
  },
)
