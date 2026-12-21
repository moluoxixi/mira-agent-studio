import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, denied } from '../../helpers/workspace.ts'
import { fetchContext } from '../../../src/modules/mcp/mcp.ts'
import { proposal } from '../../../src/modules/authoring/proposals.ts'
import { checkResponseExample } from '../../../src/modules/authoring/response-example.ts'
import { propose } from '../../../src/modules/authoring/authoring.ts'
import { openApiTools, toolIssue } from '@mira/domain/tool-spec'
import { allowDestination } from '../../../../../tests/fixtures/allow-destination.ts'
import { egressApi } from '../../../src/modules/connections/egress.ts'
import type { Action } from '@mira/domain/types'

const documentation = `openapi: 3.0.1
info: {title: 库存, version: '1'}
paths:
  /inventory:
    get:
      summary: 按公开货号核对数量
      operationId: inventory_lookup
      parameters:
        - in: query
          name: sku
          required: true
          schema: {type: string}
      responses:
        '200':
          content:
            application/json:
              schema:
                required: [count]
                type: object
                properties:
                  count: {type: integer}
        '404': {description: 货号不存在}
`
test('接入时只采纳已发现工具的说明，不能顺带开通工具或覆盖并发变更', (t) => {
  const { act, state, invite } = fixture(t)
  const editor = invite('editor')
  const service = state().team.services.find((s) => s.capabilities.some((c) => c.kind === 'tool'))!
  const cap = service.capabilities.find((c) => c.kind === 'tool')!
  const read = () => state().team.services.find((s) => s.id === service.id)!
  const display = { cap: cap.id, label: '核对商品', purpose: '核对商品名称' }
  const mutation = {
    op: 'service.update',
    id: service.id,
    at: service.at,
    enabled: service.enabled,
    allowed: service.allowed,
    approval: service.approval,
    displays: [display],
  }
  assert.throws(() => act(mutation, editor), denied)
  assert.throws(() => act({ ...mutation, displays: [{ ...display, cap: 'absent' }] }), /已发现/)
  assert.throws(() => act({ ...mutation, displays: [display, display] }))
  assert.equal(read().at, service.at)
  act(mutation)
  assert.equal(read().labels?.[cap.id].label, '核对商品')
  assert.deepEqual(read().allowed, service.allowed)
  assert.deepEqual(read().capabilities, service.capabilities)
  assert.throws(() => act(mutation), /刷新/)
  act({ op: 'service.label', id: service.id, at: read().at, ...display, label: '查询商品' })
  assert.equal(read().labels?.[cap.id].label, '查询商品')
  assert.deepEqual(read().allowed, service.allowed)
})

test('AI 接口输出与响应样例逐字段核对，未明示的字段不会自动开放', (t) => {
  const { db, user, team } = fixture(t)
  const spec = openApiTools(documentation)[0]
  spec.evidence = 'GET /inventory'
  const f = spec.outputs[0]
  f.name = 'stock'
  f.field = 'stock'
  f.type = 'integer'
  const response = '{"code":"A02","stock":"803","data":{"unit":"盒"}}'
  const request =
    'GET /inventory 按 sku 获取库存，HTTP 200 返回一个 JSON 对象。示例 ' + response + '。404 商品不存在。'
  const form = proposal(db.space(user, team).team, { op: 'api', request })
  const result = form.parse(JSON.stringify(spec))
  assert.ok('outputs' in result)
  assert.deepEqual(
    result.outputs.map((o) => o.name),
    ['stock'],
  )
  assert.match(result.questions.join(' '), /未选字段 code、data.unit/)
  assert.match(result.questions.join(' '), /类型不一致.*stock/)
  assert.doesNotMatch(result.questions.join(' '), /803|A02|盒/)
  assert.deepEqual(checkResponseExample('请求示例 ' + response, spec.outputs), [])
  assert.deepEqual(checkResponseExample('响应示例 {} ' + response, spec.outputs), [])
  assert.deepEqual(checkResponseExample('响应示例 [1,2]', spec.outputs), [])
  assert.deepEqual(checkResponseExample('Response: {"stock":12}', [{ ...f, type: 'number' }]), [])
  assert.deepEqual(checkResponseExample('返回示例 无效 JSON {字段:1}', spec.outputs), [])
})

test('从 OpenAPI 创建托管工具，核对固定目标、草稿、审批、参数映射、返回白名单和换版授权', async (t) => {
  const { db, act, team, user, invite, state, create, publish, send, jobs, finish } = fixture(t)
  const editor = invite('editor')
  const spec = openApiTools(documentation)[0]
  assert.equal(spec.method, 'GET')
  assert.equal(toolIssue(spec), '')
  spec.inputs[0].name = 'code'
  spec.outputs[0].field = 'data.count'
  const connection = {
    op: 'connector.save',
    kind: 'business',
    method: 'GET',
    url: 'https://api.example.test/inventory',
    name: '商品库存',
  }
  assert.throws(() => act({ ...connection, method: 'POST' }), denied)
  const source = act(connection)
  const sourceAt = db.registry.get(team, source)!.at
  const draft = act({ op: 'service.draft', spec: { ...spec, questions: ['请核对错误码'] }, source })
  assert.equal(state(editor).team.toolDrafts, undefined)
  const draftAt = state().team.toolDrafts![0].at
  const define = { op: 'service.define', source, sourceAt, spec, draft, draftAt, confirmed: true }
  assert.throws(() => act(define, editor), denied)
  assert.throws(() => act({ ...define, confirmed: false }), /核对/)
  assert.throws(() => act({ ...define, spec: { ...spec, path: '/unknown' } }), /路径/)
  assert.throws(() => act({ ...define, spec: { ...spec, questions: ['待查'] } }), /待确认/)
  const id = act(define)
  assert.equal(state().team.toolDrafts!.length, 0)
  const lookup = () => db.space(user, team).team.services.find((s) => s.id === id)!
  const cap = lookup().capabilities[0]
  assert.ok(cap.readOnly)
  assert.equal(state(editor).team.services.find((k) => k.id === id)?.api, undefined)
  assert.equal(lookup().enabled, false)
  assert.deepEqual(lookup().allowed, [])
  act({ op: 'service.update', id, at: lookup().at, enabled: true, allowed: [cap.id], approval: true })
  const initial = globalThis.fetch
  t.after(() => {
    globalThis.fetch = initial
  })
  let received = 0,
    bad = false
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    received++
    assert.equal(req.url, 'https://api.example.test/inventory?sku=A01')
    assert.equal(req.method, 'GET')
    return Response.json({ internal: 'never-return', data: { count: bad ? '12' : 12 } })
  }
  const invoke = (args: Record<string, unknown>) =>
    fetchContext(
      team,
      lookup(),
      [cap],
      { service: id, cap: cap.id, args },
      AbortSignal.timeout(5000),
      () => {},
      { actor: db.identity(user, team), endpoint: db.registry.get(team, source) },
    )
  await assert.rejects(invoke({ code: 123 }), /参数/)
  assert.equal(received, 0)
  const result = await invoke({ code: 'A01' })
  assert.equal(received, 1)
  assert.deepEqual(JSON.parse(result[0].text), { count: 12 })
  bad = true
  await assert.rejects(invoke({ code: 'A01' }))
  bad = false
  await allowDestination((x) => egressApi(db, user, { team, ...x }), source, 'public')
  const server = act({
    op: 'service.compose',
    name: '库存查询服务',
    description: '单接口查询',
    tools: [{ service: id, cap: cap.id, definition: cap.definition }],
  })
  const agent = create({
    services: [{ id, caps: [cap.id], via: [{ id: cap.id, server, definition: cap.definition! }] }],
  })
  publish(agent)
  const op = { service: id, cap: cap.id, args: { code: 'A01' } }
  const job = await finish(send({ agent, operation: op, confirmed: true }, editor).id, editor)
  assert.equal(received, 2)
  assert.equal(job.status, 'approval', job.error)
  const proof = jobs.inspect(user, { op: 'inspect', team, id: job.id }).proof
  jobs.update(user, { op: 'approve', team, id: job.id, proof })
  const done = await finish(job.id, editor)
  assert.equal(done.status, 'done', done.error)
  assert.equal(received, 3)
  assert.doesNotMatch(JSON.stringify(done), /never-return/)
  const prior = lookup()
  const edit = act({ op: 'service.draft', id, at: prior.at, spec, source })
  const saved = state().team.toolDrafts!.find((d) => d.id === edit)!
  assert.deepEqual(saved.target, { id, version: 1 })
  act({ ...define, draft: undefined, id, at: prior.at, spec: { ...spec, description: '新版库存查询' } })
  const stale = { ...define, id, at: lookup().at, draft: edit, draftAt: saved.at }
  assert.throws(() => act(stale), /草稿引用/)
  assert.throws(() => act({ ...stale, op: 'service.draft' }), /版本过旧/)
  assert.equal(state().team.toolDrafts!.length, 1)
  act({ ...stale, op: 'service.discard' })
  assert.equal(lookup().api?.version, 2)
  assert.equal(lookup().apiHistory?.length, 1)
  assert.equal(lookup().enabled, false)
  assert.equal(lookup().allowed.length, 0)
  assert.throws(() => send({ agent, operation: op, confirmed: true }))
  assert.equal(received, 3)
})
test('AI 草稿不自动创建、调用或授权，拒收不合格文件、未发现工具和过期回复', async (t) => {
  const { db, team, user, invite, state } = fixture(t)
  const member = invite('member')
  let calls = 0,
    active = true
  const invoke = (args: Action, value: unknown, who = user, revoke = false) =>
    propose(
      db,
      who,
      { team, model: 'local', request: '交接', ...args },
      async (g) => {
        calls++
        if (revoke) active = false
        g.usage?.(8, 4)
        return { text: JSON.stringify(value), tokens: 12 }
      },
      undefined,
      AbortSignal.timeout(2000),
      () => active,
    )
  const skill = {
    slug: 'handover',
    name: '交接检查',
    description: '交接时使用',
    content: '核对负责人',
    files: [{ name: 'scripts/report.js', text: 'console.log("hello")' }],
  }
  const before = state().team.skills.length
  await assert.rejects(invoke({ op: 'skill' }, skill, member), denied)
  await assert.rejects(invoke({ op: 'mcp', id: 'missing' }, {}))
  assert.equal(calls, 0)
  assert.deepEqual(await invoke({ op: 'skill' }, skill), skill)
  assert.equal(state().team.skills.length, before)
  await assert.rejects(
    invoke({ op: 'skill' }, { ...skill, files: [{ name: '../outside', text: 'bad' }] }),
    /路径/,
  )
  const source = state().team.services.find((s) => s.capabilities.some((c) => c.kind === 'tool'))!
  const tool = source.capabilities.find((c) => c.kind === 'tool')!
  const result = await invoke(
    { op: 'mcp', id: source.id, at: source.at, cap: tool.id },
    { label: '样例', purpose: '按货号查', cautions: '请核对', sample: { code: 'A01', unknown: 'bad' } },
  )
  assert.ok('sample' in result)
  assert.deepEqual(result.sample, { code: 'A01' })
  assert.deepEqual(result.omitted, ['unknown'])
  await assert.rejects(invoke({ op: 'skill' }, skill, user, true), denied)
  assert.equal(state().team.skills.length, before)
  assert.equal(db.runs(team).filter((r) => r.status === 'running').length, 0)
})
