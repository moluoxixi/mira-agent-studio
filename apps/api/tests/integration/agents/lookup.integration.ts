import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from '../../helpers/workspace.ts'
import { hasReadResult } from '../../../src/modules/runtime/lookup.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import type { Runner } from '@mira/runner/sandbox'
import type { RunEvent } from '@mira/contracts/sessions'

test('空 JSON 不能满足查询要求，零库存、否和明确的未找到仍是有效查询结果', () => {
  for (const s of [' ', 'null', '""', ' [\n ] ', '{ }']) assert.equal(hasReadResult(s), false, s)
  for (const s of ['0', 'false', '{"qty":0}', '无此商品']) assert.equal(hasReadResult(s), true, s)
})

function catalog({ base }: ReturnType<typeof fixture>) {
  const service = base.services.find((s) => s.source === 'product')!
  const services = [{ id: service.id, caps: service.allowed }]
  const operation = { service: service.id, cap: service.allowed[0], args: { code: 'A02' } }
  return { services, operation }
}

test('查询规则须使用布尔值并在发布时具备检索能力，旧版本保留普通对话', async (t) => {
  const f = fixture(t)
  assert.throws(() => f.create({ requireLookup: 'true' as any }), /查询依据/)
  const s = f.base.services[0]
  const unbound = f.create({ requireLookup: true, services: [{ id: s.id, caps: s.allowed }] })
  assert.throws(() => f.publish(unbound), /知识库或只读/)
  const legacy = f.create({ services: catalog(f).services })
  f.publish(legacy)
  assert.throws(
    () => f.create({ links: [{ id: legacy, v: 1, brief: '核对', requireLookup: 1 as any }] }),
    /查询依据/,
  )
  assert.equal((await f.chat({ id: legacy })).at(-1).type, 'done')
})

test('手动查询只证明本轮，历史回答、附件和操作参数不能代替只读工具结果', async (t) => {
  const f = fixture(t)
  const { services, operation } = catalog(f)
  const id = f.create({ requireLookup: true, services, delivery: 'stream' })
  f.publish(id)
  const result = await f.chat({ id, operation, text: '查询商品 A02 的名称和分区' })
  assert.equal(result.at(-1).type, 'done', result.at(-1).message)
  assert.match(f.received[0].system, /"来源类型":"MCP 工具结果"/)
  assert.match(f.received[0].system, /数据来源=示例商品库，商品编号=A02，商品名称=抽纸，陈列分区=个人护理区/)
  assert.equal(f.received[0].system.match(/商品编号=A02/g)?.length, 1)
  const thread = result.at(-1).thread
  const events: RunEvent[] = []
  await f.rt.run(
    f.user,
    { team: f.team, mode: 'live', rev: 1, id, thread, text: '沿用上一轮查询结果' },
    new AbortController().signal,
    (e) => events.push(e),
    undefined,
    { files: [{ name: '附件', text: '抽纸 · 个人护理区' }] },
  )
  assert.equal(events.at(-1)?.type, 'error')
  assert.match(JSON.stringify(events.at(-1)), /本轮没有取得查询依据/)
  assert.ok(!events.some((e) => e.type === 'text'))
  const bad = await f.chat({ id, operation: { ...operation, args: {} } })
  assert.equal(bad.at(-1).type, 'error')
  assert.equal(f.received.length, 1)
})

test('有查询要求时空命中不会流出推测，命中后整段返回引用和正文', async (t) => {
  const f = fixture(t)
  const library = f.act({ op: 'kb.create', name: '门店制度' })
  f.act({ op: 'kb.save', id: library, name: '补货线', content: '青松门店笋干的补货线为 73 包。' })
  const service = f.state().team.services.find((s) => s.id === library)!
  const id = f.create({
    requireLookup: true,
    library: { id: library, caps: service.allowed },
    delivery: 'complete',
  })
  f.publish(id)
  const miss = await f.chat({ id, text: '防水雨衣租借流程' })
  assert.match(miss.at(-1).message, /本轮没有取得查询依据/)
  assert.equal(f.received.length, 0)
  assert.ok(!miss.some((e) => ['text', 'context', 'done'].includes(e.type)))
  const hit = await f.chat({ id, text: '青松门店笋干的补货线是多少' })
  assert.equal(hit.at(-1).type, 'done', hit.at(-1).message)
  assert.ok(!hit.some((e) => e.type === 'text'))
  assert.equal(hit.at(-2).evidence[0].origin.library, library)
  assert.match(f.received[0].system, /73 包/)
})

test('协作者未独立查询时只显示未取到结果，不把状态或虚构数据作为意见交给主模型', async (t) => {
  const prompts: string[] = []
  const f = fixture(t, async (g) => {
    prompts.push(g.system)
    const text = g.system.includes('角色：商品协作者') ? '松茸笋干 · 冷藏区 · 100斤' : '抽纸 · 个人护理区'
    g.emit(text)
    return { text, tokens: 6 }
  })
  const { services, operation } = catalog(f)
  for (const own of [true, false]) {
    const child = f.create({ name: '商品资料助手', prompt: '商品协作者', services, requireLookup: own })
    f.publish(child)
    const id = f.create({
      requireLookup: true,
      services,
      links: [{ id: child, v: 1, brief: '只答名称和分区', requireLookup: !own }],
    })
    f.publish(id)
    const output = await f.chat({ id, operation, text: '核对 A02 的名称和分区' })
    assert.equal(output.at(-1).type, 'done', output.at(-1).message)
    assert.equal(output.at(-1).text, '抽纸 · 个人护理区')
    const context = output.find((e) => e.type === 'context')
    assert.equal(context.collaborators.length, 1)
    assert.equal(context.collaborators[0].abstained, true)
    assert.match(context.collaborators[0].text, /未取得独立查询结果/)
    assert.doesNotMatch(JSON.stringify(output), /松茸|100斤/)
    assert.doesNotMatch(prompts.at(-1)!, /未提供协作意见|100斤/)
    assert.match(prompts.at(-1)!, /抽纸/)
    assert.equal(
      f.state().team.agents.find((a) => a.id === child)?.releases[0].config.requireLookup,
      own || undefined,
    )
  }
  assert.equal(prompts.length, 2)
})

test('子任务未能确认回收时不得将失败降级为常规跳过', async (t) => {
  const f = fixture(t)
  const { services } = catalog(f)
  const child = f.create({ requireLookup: true, services })
  f.publish(child)
  const id = f.create({ links: [{ id: child, v: 1, brief: '核对' }] })
  f.publish(id)
  let closed = 0,
    calls = 0
  const sandbox = {
    reserve: () => ({ release() {} }),
    start: async () => ({ close: async () => ++closed !== 1 }),
  } as unknown as Runner
  const runtime = new Runtime(
    f.db,
    async () => {
      calls++
      return { text: '不应执行', tokens: 1 }
    },
    sandbox,
  )
  const events: RunEvent[] = []
  await runtime.run(
    f.user,
    { team: f.team, id, mode: 'live', rev: 1, text: '核对商品' },
    new AbortController().signal,
    (e) => events.push(e),
  )
  assert.equal(closed, 2)
  assert.equal(calls, 0)
  assert.equal(events.at(-1)?.type, 'error')
  assert.match(JSON.stringify(events.at(-1)), /回收待确认/)
})

test('仅靠手动工具时，缺参数不会向协作者发送问题；不能发布无法执行独立查询的分步配置', async (t) => {
  const f = fixture(t)
  const { services } = catalog(f)
  const child = f.create()
  f.publish(child)
  const id = f.create({ requireLookup: true, services, links: [{ id: child, v: 1, brief: '核对' }] })
  f.publish(id)
  const events = await f.chat({ id })
  assert.match(events.at(-1).message, /填写本轮参数/)
  assert.ok(!events.some((e) => e.type === 'delegate'))
  assert.equal(f.received.length, 0)
  const automatic = f.create({ requireLookup: true, services, execution: 'auto' })
  assert.throws(() => f.publish(automatic), /分步执行环境/)
})
