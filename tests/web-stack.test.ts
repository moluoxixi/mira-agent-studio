import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { Store } from '../server/store.ts'
import { application } from '../server/http.ts'
import { emptyConfig, type State } from '../shared/types.ts'
import { pendingJob, type WorkList } from '../shared/web.ts'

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
        return json({ audience: 'stock', expires_in: 90, access_token: 'temporary-fixture' })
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
    const web = application(db)
    const origin = await listen(web)
    t.after(async () => {
      await web.closeWorker()
      await close(web)
      db.db.close()
    })
    const admin = db.onboard(),
      reader = db.onboard()
    const team = db.profile(admin.user).teams[0].id
    async function call(path: string, data: object, as = admin, status = 200) {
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
    await call('jobs', { op: 'approve', id: task.id })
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
    assert.doesNotMatch(JSON.stringify(records), /C58|附件只对主助手|按核查制度/)
    await t.test('数字员工的岗位凭据与个人委托分开换取，审批人和协作助手拿不到私有记忆', async () => {
      const { id: staff } = await call('staff', {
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
      })
      await call('staff', { op: 'status', staff, status: 'active', rev: 1 })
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
        await call('jobs', { op: 'approve', id: job })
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
      const own = calls.find((c) => c.path === '/v1/responses')!.body.instructions
      assert.match(own, /个人专用备注/)
      assert.doesNotMatch(own, /岗位专用备注/)
      await call('staff', { op: 'detail', staff, id: privateWork.id }, admin, 403)
      assert.doesNotMatch(JSON.stringify(await state()), /专用备注|附件只对主助手/)
      await call('staff', {
        op: 'profile',
        stamp: (await state()).staffStamp,
        id: staff,
        rev: 2,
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
