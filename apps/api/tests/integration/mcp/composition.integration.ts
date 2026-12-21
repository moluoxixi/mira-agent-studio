import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, denied } from '../../helpers/workspace.ts'
import type { Service } from '@mira/contracts/mcp'
import { openApiTools } from '@mira/domain/tool-spec'
import { trialHash } from '../../../src/domain/core.ts'

const ref = (s: Service) => ({
  service: s.id,
  cap: s.capabilities[0].id,
  definition: s.capabilities[0].definition!,
})
function bind(s: Service, server: string) {
  const item = ref(s)
  return { id: s.id, caps: [item.cap], via: [{ id: item.cap, server, definition: item.definition }] }
}
test('服务复用同一工具，停用只影响各自的 Agent。工具版本及授权仍由来源控制', async (t) => {
  const { act, state, create, invite, publish, chat, received, user, other } = fixture(t)
  const s = state().team.services.find((s) => s.source === 'product')!
  const input = { op: 'service.compose', name: '门店 MCP', description: '查询商品', tools: [ref(s)] }
  assert.throws(() => act(input, invite('editor')), denied)
  assert.throws(() => act(input, user, other))
  assert.throws(() => act({ ...input, tools: [] }), /选择/)
  assert.throws(() => act({ ...input, tools: [ref(s), ref(s)] }), /重复/)
  assert.throws(
    () => act({ ...input, tools: [ref(state().team.services.find((s) => s.source === 'handbook')!)] }),
    denied,
  )
  const id = act(input)
  assert.throws(() => act(input), /同名/)
  const p = act({ ...input, name: '采购 MCP' })
  const pick = () => state().team.mcpServers!.find((r) => r.id === id)!
  const a = create({ services: [bind(s, id)] })
  const b = create({ services: [bind(s, p)], name: '采购' })
  const hash = (k: string) => {
    const team = state().team
    return trialHash(team, team.agents.find((a) => a.id === k)!.draft, k)
  }
  const oldA = hash(a),
    oldB = hash(b)
  const member = invite('member')
  assert.equal(state(member).team.mcpServers, undefined)
  publish(a)
  publish(b)
  const operation = { service: s.id, cap: s.capabilities[0].id, args: { code: 'A01' } }
  await chat({ id: a, operation, text: '商品 A01' })
  assert.match(JSON.stringify(received.at(-1)), /纯牛奶/)
  assert.match(JSON.stringify(received.at(-1)), /门店 MCP \/ lookup_product/)
  const visible = () => state(member).team.agents.find((x) => x.id === a)?.draft.services[0].via?.[0]?.view
  assert.deepEqual(visible(), { name: '门店 MCP', enabled: true })
  assert.equal(state(member).team.mcpServers, undefined)
  const stop = { op: 'service.availability', id, at: pick().at, enabled: false }
  act(stop)
  assert.equal(visible()?.enabled, false)
  assert.throws(() => act(stop), /刷新/)
  assert.notEqual(hash(a), oldA)
  assert.equal(hash(b), oldB)
  await assert.rejects(chat({ id: a, operation }), /停用/)
  await chat({ id: b, operation })
  act({ ...stop, at: pick().at, enabled: true })
  assert.notEqual(hash(a), oldA)
  assert.throws(() => create({ services: [bind(s, 'other')] }), /版本/)
  const wrong = bind(s, p)
  wrong.via[0].definition = 'old'
  assert.throws(() => create({ services: [wrong] }), /版本/)
  act({ op: 'service.update', id: s.id, at: s.at, allowed: [], enabled: true })
  await assert.rejects(chat({ id: b, operation }), /未授权|撤销/)
})

test('两个接口工具归入一个 MCP，勾选互不扩权，更新来源需再次核对', (t) => {
  const { act, state, db, team, create } = fixture(t)
  const make = (name: string) => {
    const source = act({
      op: 'connector.save',
      name,
      kind: 'business',
      method: 'GET',
      url: 'https://api.example.test/' + name,
    })
    const spec = openApiTools(
      JSON.stringify({
        openapi: '3.0.1',
        paths: {
          ['/' + name]: {
            get: {
              summary: '查询商品',
              operationId: name,
              parameters: [{ name: 'sku', in: 'query', required: true, schema: { type: 'string' } }],
              responses: {
                200: {
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        properties: { count: { type: 'integer' } },
                        required: ['count'],
                      },
                    },
                  },
                },
                404: { description: '未找到' },
              },
            },
          },
        },
      }),
    )[0]
    const input = {
      op: 'service.define',
      source,
      spec,
      sourceAt: db.registry.get(team, source)!.at,
      confirmed: true,
    }
    const id = act(input)
    const read = () => state().team.services.find((s) => s.id === id)!
    const open = () =>
      act({
        op: 'service.update',
        id,
        at: read().at,
        enabled: true,
        approval: true,
        allowed: read().capabilities.map((c) => c.id),
      })
    return { input, id, read, open }
  }
  const a = make('stock'),
    b = make('price')
  const input = {
    op: 'service.compose',
    name: '零售业务',
    description: '按编号查询商品',
    tools: [ref(a.read())],
  }
  const server = act(input)
  const read = () => state().team.mcpServers!.find((s) => s.id === server)!
  assert.throws(() => create({ services: [bind(a.read(), server)] }), denied)
  a.open()
  b.open()
  assert.throws(() => create({ services: [{ id: a.id, caps: [ref(a.read()).cap] }] }), /通过 MCP/)

  const id = create({ services: [bind(a.read(), server)] })
  const saved = () => state().team.agents.find((t) => t.id === id)!
  assert.throws(
    () =>
      act({
        op: 'agent.save',
        id,
        rev: saved().rev,
        config: {
          ...saved().draft,
          services: [{ id: a.id, caps: [ref(a.read()).cap] }],
        },
      }),
    /通过 MCP/,
  )
  const before = trialHash(state().team, saved().draft, id)
  const change = { ...input, id: server, at: read().at, tools: [ref(a.read()), ref(b.read())] }
  act(change)
  assert.equal(read().v, 2)
  assert.equal(read().tools.length, 2)
  assert.equal(saved().draft.services.length, 1)
  assert.equal(trialHash(state().team, saved().draft, id), before)
  assert.throws(() => act({ ...change, at: read().at, tools: [ref(b.read())] }), /解除/)
  act({ ...a.input, id: a.id, at: a.read().at })
  a.open()
  assert.throws(() => act({ ...change, at: read().at }), /定义已变化/)
  assert.throws(() => create(saved().draft), /版本/)
  act({ ...change, at: read().at, tools: [ref(a.read()), ref(b.read())] })
  assert.throws(() => create(saved().draft), /版本/)
  assert.ok(create({ name: '两个工具', services: [bind(a.read(), server), bind(b.read(), server)] }))
})
