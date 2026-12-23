import { egressApi } from '../../../src/modules/connections/egress.ts'
import { allowDestination } from '../../../../../tests/fixtures/allow-destination.ts'
import { confirmEmployeeTrial } from '../../../../../tests/helpers/employee-trial.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { application } from '../../../src/bootstrap/http.ts'
import { emptyConfig, type State } from '@mira/domain/types'
import { pendingJob, type WorkList } from '@mira/domain/web'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
}
async function close(server: Server) {
  await new Promise<void>((done) => server.close(() => done()))
}

// The browser-facing API and all outbound protocols use real loopback HTTP.
// The model and company services are isolated fixtures and make no outside calls.
test(
  'Web 全链路经本机 HTTP 联调，两位成员分工，身份代理、MCP、检索、外部协作、网关和审计互通',
  { timeout: 20000 },
  async (t) => {
    let base = ''
    const calls: { path: string; method: string; auth: string; body: any }[] = []
    const peer = createServer(async (req, res) => {
      const path = req.url!
      let data = ''
      for await (const b of req) data += b
      const body = data ? JSON.parse(data) : {}
      const method = body.method || req.method
      calls.push({ path, method, auth: req.headers.authorization || '', body })
      function json(value: unknown) {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify(value))
      }
      function rpc(result: unknown) {
        json({ jsonrpc: '2.0', id: body.id, result })
      }
      if (path === '/exchange')
        return json({
          audience: 'stock',
          expires_in: 30,
          access_token: 'temporary-fixture',
          ...(body.delegation
            ? { allowed: true, binding: body.binding, actor: body.actor, resource: body.resource }
            : {}),
        })
      if (path === '/mcp') {
        if (req.method === 'GET') {
          res.writeHead(405)
          res.end()
          return
        }
        if (method === 'initialize')
          return rpc({
            protocolVersion: body.params.protocolVersion,
            serverInfo: { name: 'local-sample', version: '1.0.0' },
            capabilities: { tools: {} },
          })
        if (method === 'notifications/initialized') {
          res.writeHead(202)
          res.end()
          return
        }
        if (method === 'tools/list')
          return rpc({
            tools: [
              {
                name: 'inventory_lookup',
                annotations: { readOnlyHint: true },
                description: '库存查询',
                inputSchema: {
                  type: 'object',
                  properties: { code: { type: 'string' } },
                  required: ['code'],
                  additionalProperties: false,
                },
              },
            ],
          })
        if (method === 'tools/call')
          return rpc({ content: [{ type: 'text', text: '商品 C58 的结余为 37 瓶' }] })
      }
      if (path === '/policy/api/v1/retrieval')
        return json({
          code: 0,
          data: {
            chunks: [
              { document_name: '库存规则 F2', content: '少于 40 瓶标记为需要补货。', similarity: 0.95 },
            ],
          },
        })
      if (path === '/peer/.well-known/agent-card.json')
        return json({
          name: '复核员',
          version: '1.0.0',
          supportedInterfaces: [{ url: base + '/peer', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
          defaultInputModes: ['text/plain'],
          defaultOutputModes: ['text/plain'],
        })
      if (path === '/peer' && method === 'SendMessage')
        return rpc({
          task: {
            id: 'approved-task',
            contextId: 'isolated',
            status: { state: 'TASK_STATE_COMPLETED' },
            artifacts: [{ artifactId: 'result', parts: [{ text: '复核时请注明计量单位' }] }],
          },
        })
      if (path === '/v1/responses') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(
          'data: ' +
            JSON.stringify({ type: 'response.output_text.delta', delta: 'C58 结余 37 瓶，需补货。' }) +
            '\n\n',
        )
        res.end(
          'data: ' +
            JSON.stringify({
              type: 'response.completed',
              response: {
                status: 'completed',
                usage: { input_tokens: 152, output_tokens: 16, total_tokens: 168 },
              },
            }) +
            '\n\n',
        )
        return
      }
      res.writeHead(404)
      res.end()
    })
    base = await listen(peer)
    t.after(() => close(peer))
    for (const [key, value] of Object.entries({
      MIRA_BROKER_URL: base + '/exchange',
      MIRA_BROKER_KEY: 'broker-fixture',
      MIRA_BROKER_ROUTES: JSON.stringify({ stock: base + '/mcp' }),
      MIRA_BROKER_ALLOW_LOCAL: '1',
      MIRA_BROKER_ALLOW_EMPLOYEES: '0',
      MIRA_OPERATORS: '',
    })) {
      const old = process.env[key]
      process.env[key] = value
      t.after(() => {
        if (old === undefined) delete process.env[key]
        else process.env[key] = old
      })
    }
    const db = new Store(':memory:')
    const web = await application(db)
    const origin = await listen(web)
    t.after(async () => {
      await web.dispose()
      db.db.close()
    })
    const admin = db.onboard(),
      reader = db.onboard()
    const team = db.profile(admin.user).teams[0].id
    async function call(path: string, data: object, as = admin, status = 200): Promise<any> {
      const response = await fetch(origin + '/api/' + path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: origin,
          Cookie: 'mira_session=' + as.token,
          'X-Mira-User': as.user,
        },
        body: JSON.stringify({ team, ...data }),
        signal: AbortSignal.timeout(6000),
      })
      const result = await response.json()
      if (
        status === 200 &&
        response.status === 409 &&
        result.impactPreview &&
        !Object.hasOwn(data, 'impactLock')
      ) {
        assert.ok(result.impactPreview.lock && Array.isArray(result.impactPreview.items))
        assert.doesNotMatch(JSON.stringify(result), /broker-fixture|temporary-fixture|shared-fixture/)
        return call(path, { ...data, impactLock: result.impactPreview.lock }, as, status)
      }
      assert.equal(response.status, status, result.message || path)
      assert.doesNotMatch(JSON.stringify(result), /broker-fixture|temporary-fixture|shared-fixture/)
      return result
    }
    const act = async (data: object, as = admin) => (await call('action', data, as)).result as string
    const state = async (as = admin): Promise<State> => call('state', {}, as)
    const code = await act({ op: 'invite', role: 'member' })
    await act({ op: 'team.join', code }, reader)
    const register = (kind: string, path: string, opts: object = {}) =>
      act({
        op: 'connector.save',
        kind,
        url: base + path,
        name: '测试 ' + kind,
        key: 'shared-fixture',
        ...opts,
      })
    const model = await register('responses', '/v1', { model: 'fixture-llm', inputPrice: 2, outputPrice: 5 })
    await act({ op: 'model.update', models: [model], defaultModel: model })
    const collab = await register('a2a', '/peer')
    const source = await register('mcp', '/mcp', { target: 'stock', key: '' })
    const rules = await register('ragflow', '/policy', { datasets: ['F2'] })
    async function grant(source: string, approval = false) {
      const id = await act({ op: 'service.add', source })
      const s = (await state()).team.services.find((x) => x.id === id)!
      assert.deepEqual(s.allowed, [])
      const caps = s.capabilities.map((c) => c.id)
      await act({ op: 'service.update', id, at: s.at, enabled: true, allowed: caps, approval })
      return { id, caps }
    }
    const tool = await grant(source, true),
      kb = await grant(rules)
    const space = (await state()).team
    const library = space.services.find((s) => s.id === kb.id)!
    assert.equal(library.policy?.scope, 'selected')
    await call('knowledge', { op: 'search', id: kb.id, question: '库存制度' }, reader, 403)
    await call(
      'action',
      { op: 'kb.policy', id: library.id, scope: 'team', at: library.at, revision: 0, grants: [] },
      admin,
      400,
    )
    const grantReaders = (members: string[], revision: number) =>
      act({
        op: 'kb.policy',
        id: library.id,
        scope: 'selected',
        at: library.at,
        revision,
        wholeConfirmed: true,
        grants: [{ id: admin.user, level: 'read' }, ...members.map((id) => ({ id, level: 'search' }))],
      })
    await grantReaders([reader.user], 0)
    const v = space.directory!.find((p) => p.id === collab)!.v
    const config = {
      ...emptyConfig(model),
      name: '库存复核助手',
      prompt: '按核查制度回答',
      skills: [{ id: space.skills[0].id, v: 1 }],
      services: [tool, kb],
      links: [{ id: collab, v, brief: '核对表述' }],
    }
    const id = await act({ op: 'agent.save', config })
    await allowDestination((x) => call('egress', x), model, 'model', [id])
    await allowDestination((x) => call('egress', x), rules, 'search', [id])
    await allowDestination((x) => call('egress', x), collab, 'peer', [id])
    await act({ op: 'agent.publish', id, rev: 1, audience: 'team', note: '测试发布' })
    const publicView = await state(reader)
    assert.doesNotMatch(JSON.stringify(publicView), /按核查制度|核对表述|127\.0\.0\.1/)
    const item = {
      op: 'send',
      agent: id,
      v: 1,
      text: '请核对 C58 库存',
      reason: '商品复核',
      files: [{ name: '内部附件.txt', text: '附件只对主助手可见' }],
      operation: { service: tool.id, cap: tool.caps[0], args: { code: 'C58' } },
      nonce: 'sample-confirmed',
    }
    calls.length = 0
    await call('jobs', item, reader, 400)
    const task = await call('jobs', { ...item, confirmed: true }, reader)
    const pending: WorkList = await call('jobs', { op: 'list' })
    assert.equal(pending.approvals[0].id, task.id)
    assert.doesNotMatch(JSON.stringify(pending), /C58|内部附件|仅对主助手/)
    assert.equal(calls.length, 0)
    const inspection = await call('jobs', { op: 'inspect', id: task.id })
    assert.deepEqual(inspection.arguments, { code: 'C58' })
    assert.doesNotMatch(JSON.stringify(inspection), /附件|请核对|仅对主助手/)
    await call('jobs', { op: 'inspect', id: task.id }, reader, 403)
    await call(
      'jobs',
      { op: 'approve', id: task.id, proof: inspection.proof, args: { code: 'C99' } },
      undefined,
      409,
    )
    const invalid = await call('jobs', { op: 'approve', id: task.id, proof: 'old' }, undefined, 409)
    assert.equal(invalid.code, undefined)
    const { approvalRequestId, expectedRevision } = inspection
    assert.ok(approvalRequestId && expectedRevision)
    assert.equal(approvalRequestId, pending.approvals[0].approvalRequestId)
    assert.equal(expectedRevision, pending.approvals[0].updated)
    const command = {
      op: 'approve',
      id: task.id,
      proof: inspection.proof,
      commandId: 'review-C58',
      approvalRequestId,
      expectedRevision,
    }
    const stale = await call('jobs', { ...command, expectedRevision: expectedRevision - 1 }, undefined, 409)
    assert.equal(stale.code, 'RECONFIRM_REQUIRED')
    assert.equal(calls.length, 0)
    const receipt = await call('jobs', command)
    assert.deepEqual(receipt, { ok: true, approvalRequestId, decision: 'approved', attempt: 1 })
    assert.deepEqual(await call('jobs', command), receipt)
    const changed = await call('jobs', { ...command, op: 'reject', reason: '过期决定' }, undefined, 409)
    assert.equal(changed.code, 'SUBMISSION_CONFLICT')
    await call('jobs', { op: 'approve', id: task.id, proof: inspection.proof }, undefined, 409)
    const list = async (): Promise<WorkList> => call('jobs', { op: 'list', session: task.session }, reader)
    let job = (await list()).items[0]
    for (let i = 0; i < 100 && pendingJob(job.status); i++) {
      await delay(40)
      job = (await list()).items[0]
    }
    assert.equal(job.status, 'done', job.error)
    assert.equal(job.answer, 'C58 结余 37 瓶，需补货。')
    assert.equal(job.tokens, 168)
    assert.match(job.evidence![0].text, /40 瓶/)
    assert.match(job.collaborators![0].text, /计量单位/)
    const exchange = calls.find((c) => c.path === '/exchange')!
    assert.equal(exchange.auth, 'Bearer broker-fixture')
    assert.equal(exchange.body.actor, reader.user)
    assert.equal(exchange.body.team, team)
    assert.equal(exchange.body.target, 'stock')
    assert.equal(exchange.body.trace, job.runId)
    assert.equal(exchange.body.resource, base + '/mcp')
    const op = calls.filter((c) => c.method === 'tools/call')
    assert.equal(op.length, 1)
    assert.equal(op[0].auth, 'Bearer temporary-fixture')
    assert.deepEqual(op[0].body.params.arguments, { code: 'C58' })
    const prompt = calls.find((c) => c.path === '/v1/responses')!
    assert.equal(prompt.auth, 'Bearer shared-fixture')
    assert.equal(prompt.body.store, false)
    for (const phrase of [
      '复核时请注明计量单位',
      '按核查制度回答',
      '附件只对主助手可见',
      '少于 40 瓶',
      '结余为 37 瓶',
      '交接记录整理',
    ])
      assert.ok(prompt.body.instructions.includes(phrase), phrase)
    assert.doesNotMatch(JSON.stringify(prompt.body), /temporary-fixture|shared-fixture|broker-fixture/)
    const delegated = calls.find((c) => c.method === 'SendMessage')!
    assert.match(JSON.stringify(delegated.body), /请核对 C58 库存/)
    assert.doesNotMatch(JSON.stringify(delegated.body), /附件只对主助手|结余为|交接记录整理/)
    assert.deepEqual(calls.find((c) => c.path === '/policy/api/v1/retrieval')!.body.dataset_ids, ['F2'])
    const records = await call('records', { op: 'runs', q: task.id })
    assert.equal(records.total, 2)
    assert.ok(records.items.every((r: { trace: string }) => r.trace === job.runId))
    assert.doesNotMatch(JSON.stringify(records), /(?<![\w-])C58(?![\w-])|附件只对主助手|按核查制度/)
    await t.test('数字员工的岗位凭据与个人委托分开换取，审批人和协作助手拿不到私有记忆', async () => {
      const profile = {
        op: 'profile',
        stamp: (await state()).staffStamp,
        name: '小查',
        code: 'K-58',
        department: '仓库',
        title: '查库存',
        duties: '复核库存',
        manager: reader.user,
        agents: [id],
        tools: [{ service: tool.id, cap: tool.caps[0], field: 'code', values: ['C58'] }],
      }
      await call('staff', profile, admin, 403)
      const { id: staff } = await call('staff', { ...profile, agents: [], tools: [] })
      await grantReaders([reader.user, staff], 1)
      await call('staff', { ...profile, id: staff, rev: 1, stamp: (await state()).staffStamp })
      await call('staff', { op: 'status', staff, status: 'active', rev: 2 }, admin, 403)
      await confirmEmployeeTrial((x) => call('staff', x, reader), staff, id)
      await call('staff', { op: 'status', staff, status: 'active', rev: 2 })
      await call('staff', { op: 'remember', staff, lane: 'post', text: '岗位专用备注' }, reader)
      await call('staff', { op: 'remember', staff, lane: 'personal', text: '个人专用备注' }, reader)
      async function order(lane: string, nonce: string) {
        calls.length = 0
        const { id: caseId } = await call(
          'staff',
          {
            ...item,
            op: 'create',
            staff,
            lane,
            nonce,
            title: '库存核对',
            deadline: Date.now() + 120000,
            confirmed: true,
          },
          reader,
        )
        const read = () => call('staff', { op: 'detail', staff, id: caseId }, reader)
        const { job } = await read()
        const inspection = await call('jobs', { op: 'inspect', id: job })
        assert.doesNotMatch(JSON.stringify(inspection), /岗位专用备注|个人专用备注/)
        await call('jobs', { op: 'approve', id: job, proof: inspection.proof })
        for (let n = 0; n < 120; n++) {
          const detail = await read()
          if (detail.status !== 'working') return detail
          await delay(40)
        }
        throw Error('员工执行超时')
      }
      const blocked = await order('post', 'blocked')
      assert.equal(blocked.status, 'failed')
      assert.ok(!calls.some((c) => c.path === '/exchange' || c.method === 'tools/call'))
      process.env.MIRA_BROKER_ALLOW_EMPLOYEES = '1'
      const work = await order('post', 'post')
      assert.equal(work.status, 'review', work.outputs[0]?.error)
      const grant = calls.find((c) => c.path === '/exchange')!
      assert.equal(grant.body.actor, staff)
      assert.equal(grant.body.delegation.employeeId, staff)
      assert.equal(grant.body.delegation.lane, 'post')
      assert.equal(grant.body.delegation.jobId, grant.body.invocation.job)
      assert.equal(grant.body.delegation.operation.cap, grant.body.invocation.cap)
      assert.deepEqual(grant.body.employee, { code: 'K-58', caseId: work.id })
      assert.equal(grant.body.subject, undefined)
      assert.equal(grant.body.trace, work.outputs[0].runId)
      assert.equal(calls.filter((c) => c.method === 'tools/call').length, 1)
      const main = calls.find((c) => c.path === '/v1/responses')!.body.instructions
      assert.match(main, /岗位专用备注/)
      assert.doesNotMatch(main, /个人专用备注/)
      assert.doesNotMatch(
        JSON.stringify(calls.find((c) => c.method === 'SendMessage')!.body),
        /专用备注|附件只对主助手/,
      )
      const privateWork = await order('personal', 'personal')
      assert.equal(privateWork.status, 'review', privateWork.outputs[0]?.error)
      const personal = calls.find((c) => c.path === '/exchange')!
      assert.equal(personal.body.actor, reader.user)
      assert.equal(personal.body.employee, undefined)
      assert.equal(personal.body.delegation.employeeId, staff)
      assert.equal(personal.body.delegation.lane, 'personal')
      assert.equal(personal.body.delegation.by, reader.user)
      const own = calls.find((c) => c.path === '/v1/responses')!.body.instructions
      assert.match(own, /个人专用备注/)
      assert.doesNotMatch(own, /岗位专用备注/)
      await call('staff', { op: 'detail', staff, id: privateWork.id }, admin, 403)
      assert.doesNotMatch(JSON.stringify(await state()), /专用备注|附件只对主助手/)
      await call('staff', {
        op: 'profile',
        stamp: (await state()).staffStamp,
        id: staff,
        rev: 3,
        name: '小查',
        department: '仓库',
        title: '查库存',
        duties: '复核库存',
        manager: admin.user,
        agents: [],
      })
    })
    await act({ op: 'member.remove', id: reader.user })
    await call('jobs', { op: 'list', session: task.session }, reader, 403)
  },
)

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
