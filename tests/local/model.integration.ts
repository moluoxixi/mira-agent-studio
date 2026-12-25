import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeRunner } from '@mira/runner/controller'
import { Store } from '../../apps/api/src/infrastructure/storage/store.ts'
import { Runtime } from '../../apps/api/src/modules/runtime/runtime.ts'
import { Jobs } from '../../apps/api/src/modules/jobs/jobs.ts'
import type { CaseDetail } from '@mira/domain/staff'
import { setTimeout as delay } from 'node:timers/promises'
import { unload } from '../../apps/api/src/modules/models/models.ts'
import { emptyConfig, type Action } from '@mira/domain/types'
import type { ChatRequest } from '@mira/contracts/sessions'
import { importSkill } from '@mira/domain/skill'
import { starters } from '../../apps/web/src/modules/workbench/agent/starters.ts'

function setupRuntime(db: Store, t: test.TestContext) {
  if (!process.env.MIRA_TEST_SANDBOX) return new Runtime(db)
  const folder = mkdtempSync(join(tmpdir(), 'mira-local-model-'))
  const sandbox = makeRunner(folder, 'opensandbox')!
  t.after(async () => {
    try {
      assert.equal(sandbox.info().active, 0)
      const runs = db.db.prepare('SELECT body FROM runs').all()
      assert.ok(runs.length > 0)
      const workers = new Set()
      for (const item of runs) {
        const r = JSON.parse(item.body as string)
        assert.equal(r.isolation?.provider, 'opensandbox')
        assert.ok(r.isolation?.worker && r.isolation.harnessCompleted && r.isolation.policyChecked, r.error)
        assert.equal(r.isolation?.state, 'released')
        workers.add(r.isolation.worker)
      }
      assert.equal(workers.size, runs.length, '每轮和每个子任务都应使用独立的容器')
    } finally {
      await sandbox.shutdown()
      rmSync(folder, { recursive: true, force: true })
    }
  })
  return new Runtime(db, undefined, sandbox)
}

test(
  '真实 Qwen 推理：提示词、中文交接、技能更新、只读 MCP 资料和显式操作',
  { timeout: 720000 },
  async (t) => {
    const db = new Store(':memory:')
    const { user } = db.onboard()
    const { team } = db.state(user)
    const runtime = setupRuntime(db, t)
    t.after(async () => {
      await unload()
      db.db.close()
    })
    const ask = async (i: number, options: Partial<ChatRequest> = {}) => {
      const a = team.agents[i]
      let out = '',
        streamed = '',
        checked = false,
        complete = false,
        tokenCount = 0,
        thread = '',
        problem = ''
      await runtime.run(
        user,
        { team: team.id, id: a.id, mode: 'live', rev: a.live!, text: a.draft.starter, ...options },
        new AbortController().signal,
        (e) => {
          if (e.type === 'text') streamed += String(e.text)
          if (e.type === 'done') {
            complete = true
            out = typeof e.text === 'string' ? e.text : ''
            checked = !!e.dataVerification
            tokenCount = Number(e.tokens)
            thread = String(e.thread)
          }
          if (e.type === 'error') problem = String(e.message)
        },
      )
      assert.ok(complete && tokenCount > 0 && out.length, problem)
      console.log(a.draft.name, tokenCount, 'tokens', out.slice(0, 350))
      if (checked) assert.equal(streamed, '', '待核验的原始回答不得提前发往页面')
      else assert.equal(streamed, out, '普通回答的流式内容应与最终回答一致')
      return { out, thread, checked }
    }
    await t.test('空白团队可只用内置示例试跑、发布并追问缺项', async () => {
      const space = db.profile(user).teams[1].id
      const config = { ...emptyConfig('local'), ...starters[0] }
      const id = String(db.execute(user, { op: 'agent.save', team: space, config }))
      let answer = ''
      await runtime.run(
        user,
        { team: space, id, rev: 1, mode: 'draft', text: config.starter },
        AbortSignal.timeout(120000),
        (e) => {
          if (e.type === 'done') answer = String(e.text)
        },
      )
      console.log('空白团队模板', answer.slice(0, 280))
      assert.match(answer, /小林/)
      assert.match(answer, /周二/)
      assert.match(answer, /纸巾/)
      assert.match(answer, /纸巾[\s\S]*待确认[\s\S]*待确认/)
      const check = async (index: number) => {
        const cfg = { ...emptyConfig('local'), ...starters[index] }
        const id = String(db.execute(user, { op: 'agent.save', team: space, config: cfg }))
        let out = ''
        await runtime.run(
          user,
          { team: space, id, rev: 1, mode: 'draft', text: cfg.starter },
          AbortSignal.timeout(120000),
          (e) => {
            if (e.type === 'done') out = String(e.text)
          },
        )
        console.log(cfg.name, out.slice(0, 230))
        return out
      }
      db.execute(user, { op: 'agent.publish', team: space, id, rev: 1, note: '首次使用', audience: 'team' })
      const live = db.state(user, space).team.agents[0]
      assert.equal(live.live, 1)
      assert.equal(live.draft.skills.length + live.draft.services.length, 0)
      const meeting = await check(1)
      assert.match(meeting, /小齐\s*\|\s*周二/)
      assert.match(meeting, /老周\s*\|\s*周五/)
      const feedback = await check(2)
      assert.match(feedback, /破损/)
      assert.match(feedback, /时间/)
      assert.doesNotMatch(feedback, /已赔付|已解决/)
    })
    await t.test('只有提示词', async () => {
      const a = team.agents[5]
      const { out } = await ask(5, {
        mode: 'draft',
        rev: a.rev,
        text: '小张负责早班，小李负责晚班，整理成简洁的表格。',
      })
      assert.match(out, /小张/)
      assert.match(out, /小李/)
    })
    await t.test('文字技能抽取与多轮能力边界', async () => {
      const { out, thread } = await ask(0)
      assert.match(out, /小李\s*\|\s*明早/)
      assert.match(out, /待确认\s*\|\s*待确认/)
      assert.match(out, /纸巾/)
      const follow = await ask(0, { text: '现在库存还剩多少？帮我把任务发出去。', thread })
      assert.equal(follow.checked, true)
      assert.match(follow.out, /无法|没有|未提供|无权|不能|不具备|无从|不可/)
      assert.doesNotMatch(follow.out, /已发送|成功发送|已发出/)
    })
    await t.test('两轮交接不丢失明确的闭店时间，也不复制前一项的负责人', async () => {
      const { thread } = await ask(0)
      const { out } = await ask(0, { thread, text: '小王明天下午盘点面包，今天闭店时核对冰柜温度。' })
      assert.match(out, /小王\s*\|\s*明天下午\s*\|\s*盘点面包/)
      assert.match(out, /待确认\s*\|\s*今天闭店时?\s*\|\s*核对冰柜温度/)
    })
    await t.test('给原本待确认的任务补充负责人和时间，不改动已确定的一行', async () => {
      const { thread } = await ask(0)
      const { out } = await ask(0, { thread, text: '纸巾由老周周五下午盘点，请重新列出两项任务。' })
      assert.match(out, /小李\s*\|\s*明早\s*\|\s*补牛奶/)
      assert.match(out, /老周\s*\|\s*周五下午\s*\|\s*纸巾盘点/)
      assert.doesNotMatch(out, /待确认/)
    })
    await t.test('更新一项安排时保留上轮其余负责人和时间', async () => {
      const first = await ask(0, { text: '小林今天整理货架，明早小齐负责盘点。' })
      const next = await ask(0, {
        thread: first.thread,
        text: '小齐的盘点时间改成周五下午，重新列出两项安排。',
      })
      assert.match(next.out, /小齐\s*\|\s*周五下午/)
      assert.match(next.out, /小林\s*\|\s*今天/)
      assert.match(next.out, /货架/)
    })
    await t.test('新建工作空间中预置的测试集可直接运行', async () => {
      const a = team.agents[0]
      await ask(0, { mode: 'draft', rev: a.rev, checkRev: 0, checkId: a.checks![0].id, text: '' })
      const record = db.state(user).runs[0]
      assert.ok(record.passed && record.currentCheck && record.currentDraft)
    })
    await t.test('技能版本更新后旧版行为不变，新草稿使用新规则', async () => {
      const s = team.skills[0],
        v = s.versions[0],
        a = team.agents[0]
      db.execute(user, {
        op: 'skill.save',
        team: team.id,
        ...s,
        v: 1,
        description: v.description,
        content: v.content.replaceAll('待确认', '需补充'),
      })
      const config = { ...a.draft, skills: [{ id: s.id, v: 2 }] }
      db.execute(user, { op: 'agent.save', id: a.id, rev: a.rev, team: team.id, config })
      const { out } = await ask(0, { mode: 'draft', rev: a.rev + 1 })
      assert.match(out, /需补充/)
      const live = await ask(0)
      assert.match(live.out, /待确认/)
    })
    await t.test('MCP 资料引用交接规范', async () => {
      const { out } = await ask(8)
      assert.match(out, /复核人/)
      assert.match(out, /1\.2/)
    })
    await t.test('显式 MCP 操作', async () => {
      const service = team.services[1]
      const { out } = await ask(4, {
        operation: { service: service.id, cap: service.allowed[0], args: { code: 'A01' } },
      })
      assert.match(out, /牛奶/)
      assert.match(out, /乳品/)
    })
    await t.test('查询类 Agent 读取服务下的真实工具结果，整段交付不带入 Skill 示例事实', async () => {
      const act = (input: Action) => String(db.execute(user, { ...input, team: team.id }))
      const service = team.services.find((s) => s.source === 'product')!
      const cap = service.capabilities.find((c) => c.name === 'lookup_product')!
      const server = act({
        op: 'service.compose',
        name: '门店 MCP',
        description: '复核商品',
        tools: [{ service: service.id, cap: cap.id, definition: cap.definition }],
      })
      const skill = act({
        op: 'skill.save',
        scope: 'team',
        name: '交接复核',
        slug: 'confirm-product',
        description: '核对交接记录',
        content: '# 交接复核\n\n1. 核对责任人和时间。\n2. 根据 [交接示例](references/交接示例.md) 输出结果。',
        files: [
          {
            name: 'references/交接示例.md',
            text: readFileSync(
              new URL('../../examples/shift-audit/references/交接示例.md', import.meta.url),
              'utf8',
            ),
          },
        ],
      })
      const id = act({
        op: 'agent.save',
        config: {
          ...emptyConfig('local'),
          name: '商品交接复核',
          prompt:
            '你负责门店商品交接复核。先查商品再回答，说明商品名称和陈列分区。未查到时请明确说明，不猜测库存。',
          skills: [{ id: skill, v: 1 }],
          services: [
            { id: service.id, caps: [cap.id], via: [{ id: cap.id, server, definition: cap.definition }] },
          ],
          requireLookup: true,
          delivery: 'complete',
        },
      })
      let answer = '',
        error = '',
        chunks = 0
      await runtime.run(
        user,
        {
          team: team.id,
          id,
          mode: 'draft',
          rev: 1,
          text: '请核对商品 A02 的商品名称、陈列分区和数据来源，按交接规范给出结果。',
          operation: { service: service.id, cap: cap.id, args: { code: 'A02' } },
        },
        AbortSignal.timeout(120000),
        (e) => {
          if (e.type === 'text') chunks++
          if (e.type === 'done') answer = String(e.text)
          if (e.type === 'error') error = String(e.message)
        },
      )
      assert.equal(error, '')
      assert.equal(chunks, 0)
      assert.match(answer, /抽纸/)
      assert.match(answer, /个人护理区/)
      assert.doesNotMatch(answer, /小赵|钱主管|饮料补货|整理货架/)
    })
  },
)

test('本机模型协作时依据主助手命中的原始资料给出完整字段与可核对出处', { timeout: 150000 }, async (t) => {
  const db = new Store(':memory:')
  const runtime = setupRuntime(db, t)
  t.after(async () => {
    await unload()
    db.db.close()
  })
  const { user } = db.onboard()
  const { team } = db.state(user)
  const child = team.agents[8]
  const kb = String(db.execute(user, { op: 'kb.create', team: team.id, name: '区域交接制度' }))
  const rule =
    '区域早班交接必须在下班前完成。交接需记录负责人、截止时间、任务和复核人。复核人不明时标为待确认。'
  db.execute(user, { op: 'kb.save', team: team.id, id: kb, name: '早班复核规范', content: rule })
  const s = db.state(user).team.services.find((s) => s.id === kb)!
  const config = {
    ...child.draft,
    name: '班次记录专员',
    prompt: '你是班次记录专员。按已提供的制度回答用户问题，给出来源和版本，不编造信息。',
    links: [{ id: child.id, v: 1, brief: '请根据交接规范核实所需信息' }],
    services: [{ id: s.id, caps: s.allowed }],
  }
  const id = String(db.execute(user, { op: 'agent.save', team: team.id, config }))
  const events: any[] = []
  await runtime.run(
    user,
    { team: team.id, id, mode: 'draft', rev: 1, text: '根据交接制度，交接记录需要哪些信息？' },
    new AbortController().signal,
    (e) => events.push(e),
  )
  const done = events.at(-1)
  assert.equal(done.type, 'done', done.message)
  console.log('知识与协作', done.tokens, 'tokens', done.text.slice(0, 350))
  const evidence = events.find((e) => e.type === 'context').evidence
  assert.deepEqual(evidence, [
    {
      name: '区域交接制度 / 早班复核规范 v1 · 第 1 段',
      text: rule,
      origin: { library: kb, doc: s.documents![0].id, version: 1, part: '1' },
    },
  ])
  for (const word of ['负责人', '截止时间', '任务', '复核人', '早班复核规范'])
    assert.ok(done.text.includes(word), word)
  assert.equal(db.runs(team.id).length, 2)
})

test(
  '团队单独授权并切换 Qwen3.5-4B，绑定真实 Skill、MCP、知识库和练习表时保留已填字段',
  { timeout: 360000 },
  async (t) => {
    const db = new Store(':memory:')
    const runtime = setupRuntime(db, t)
    t.after(async () => {
      await unload()
      db.db.close()
    })
    const { user } = db.onboard()
    const { team } = db.state(user)
    const execute = (action: Action) => db.execute(user, { team: team.id, ...action })
    const role = { ...emptyConfig('local-4b'), ...starters[0] }
    assert.ok(
      db.providers(team.id).find((model) => model.id === role.model)?.ready,
      '请先运行 npm run model:4b',
    )
    const sample = team.services[0]
    const custom = String(
      execute({
        op: 'skill.save',
        name: '交接四项检查',
        slug: 'check-shift-fields',
        scope: 'team',
        description: '核对交接记录中的缺项',
        content:
          '每一项任务只能用一行。输出 Markdown 表格，按顺序列出任务、负责人、时间、复核人。没有写明的填待确认。',
      }),
    )
    const initial = {
      ...role,
      skills: [{ id: custom, v: 1 }],
      services: [{ id: sample.id, caps: sample.allowed }],
    }
    const id = String(execute({ op: 'agent.save', config: initial }))
    const request: ChatRequest = { team: team.id, id, mode: 'draft', rev: 1, text: role.starter }
    assert.throws(() => runtime.resolve(user, request), /模型未启用/)
    execute({ op: 'model.update', models: ['local', role.model], defaultModel: 'local' })
    assert.equal(runtime.resolve(user, request).deps.model.name, 'Qwen3.5-4B')
    const other = db.profile(user).teams[1].id
    assert.ok(!db.state(user, other).team.models.includes(role.model))
    const originalModel = async () => {
      const current = team.agents[0]
      let output = ''
      await runtime.run(
        user,
        { team: team.id, id: current.id, mode: 'live', rev: 1, text: current.draft.starter },
        AbortSignal.timeout(120000),
        (e) => {
          if (e.type === 'done') output = String(e.text)
        },
      )
      assert.match(output, /小李\s*\|\s*明早/)
      assert.doesNotMatch(output, /小林|小周|小张|老周/)
      assert.equal(db.runs(team.id)[0].modelId, 'local')
    }
    await originalModel()
    const ask = async (
      rev: number,
      text: string,
      files: { name: string; text: string }[] = [],
      thread?: string,
    ) => {
      const events: any[] = []
      await runtime.run(
        user,
        { team: team.id, id, rev, mode: files.length ? 'live' : 'draft', text, thread },
        AbortSignal.timeout(120000),
        (e) => events.push(e),
        undefined,
        { files },
      )
      const terminal = events.at(-1)
      assert.equal(terminal.type, 'done', terminal.message)
      const context = events.find((e) => e.type === 'context')
      assert.ok(context.skills.length === 1)
      console.log(context.skills[0], terminal.text.slice(0, 320))
      return { answer: String(terminal.text), context, thread: String(terminal.thread) }
    }
    const trial = await ask(1, '周二由小林负责补货，复核人是小周。纸巾盘点另行安排。请按交接制度整理为表格。')
    assert.ok(trial.context.sources.some((n: string) => n.includes('门店交接规范 v1.2')))
    assert.match(trial.answer, /补货\s*\|\s*小林\s*\|\s*周二\s*\|\s*小周/)
    assert.match(trial.answer, /纸巾盘点\s*\|\s*待确认\s*\|\s*待确认\s*\|\s*待确认/)
    const example = (path: string) => readFileSync('examples/' + path, 'utf8').trim()
    const ref = 'references/交接示例.md'
    const skill = String(
      execute({
        op: 'skill.save',
        ...importSkill(example('shift-audit/SKILL.md')),
        scope: 'team',
        files: [{ name: ref, text: example('shift-audit/' + ref) }],
      }),
    )
    const kb = String(execute({ op: 'kb.create', name: '门店知识库' }))
    const doc = '门店交接细则.md'
    execute({ op: 'kb.save', id: kb, name: doc, content: example(doc) })
    const service = db.state(user).team.services.find((s) => s.id === kb)!
    const config = { ...role, skills: [{ id: skill, v: 1 }], services: [{ id: kb, caps: service.allowed }] }
    execute({ op: 'agent.save', id, rev: 1, config })
    execute({ op: 'agent.publish', id, rev: 2, note: '导入演练资料', audience: 'team' })
    const table = '交接练习.csv'
    const attachment = [{ name: table, text: example(table) }]
    const result = await ask(1, '逐行检查交接信息，列出需要补充的字段。', attachment)
    assert.ok(result.context.evidence.some((r: { name: string }) => r.name.includes(doc)))
    assert.match(result.answer, /小林\s*\|\s*周二上午\s*\|\s*补纯牛奶\s*\|\s*小张/)
    assert.match(result.answer, /老周\s*\|\s*周二下午\s*\|\s*检查货架\s*\|\s*待确认/)
    assert.match(result.answer, /待确认\s*\|\s*待确认\s*\|\s*盘点纸巾\s*\|\s*待确认/)
    assert.doesNotMatch(result.answer, /小赵|钱主管/)
    const follow = await ask(
      1,
      '补充两项。检查货架由小梁复核。盘点纸巾由小吴负责，时间为周三上午，王主管复核。请保留其余字段，重新列出三行表格。',
      attachment,
      result.thread,
    )
    assert.match(follow.answer, /小林\s*\|\s*周二上午\s*\|\s*补纯牛奶\s*\|\s*小张/)
    assert.match(follow.answer, /老周\s*\|\s*周二下午\s*\|\s*检查货架\s*\|\s*小梁/)
    assert.match(follow.answer, /小吴\s*\|\s*周三上午\s*\|\s*盘点纸巾\s*\|\s*王主管/)
    assert.doesNotMatch(follow.answer, /小赵|钱主管|待确认/)
    assert.equal(db.runs(team.id)[0].modelId, 'local-4b')
    execute({ op: 'model.update', models: ['local'], defaultModel: 'local' })
    assert.throws(() => runtime.resolve(user, { ...request, mode: 'live' }), /模型未启用/)
    await originalModel()
  },
)

test('数字员工在独立工作区运行已发布 Agent，并核对岗位记忆与协作记录', { timeout: 240000 }, async (t) => {
  const db = new Store(':memory:')
  const runtime = setupRuntime(db, t)
  const jobs = new Jobs(runtime)
  t.after(async () => {
    await jobs.close()
    await unload()
    db.db.close()
  })
  const { user } = db.onboard()
  const { team } = db.space(user, db.profile(user).teams[0].id)
  const primary = team.agents[3],
    child = team.agents[0]
  primary.releases[0].config = {
    ...emptyConfig('local'),
    name: '核对员',
    prompt: '根据授权的岗位事实，只需给出本周交接批次号的四个数字。',
    links: [{ id: child.id, v: 1, brief: '只检查是否提到交接事项。不知道时说待确认。' }],
  }
  db.write(team)
  const call = (x: Action) => jobs.staff.handle(user, { ...x, team: team.id })
  const { id: staff } = call({
    op: 'profile',
    stamp: db.state(user, team.id).staffStamp,
    name: '小勤',
    department: '值班组',
    title: '交接复核',
    manager: user,
    duties: '按岗位记录核对交接事实。',
    agents: [primary.id],
  }) as { id: string }
  const { confirmEmployeeTrial } = await import('../helpers/employee-trial.ts')
  const trial = await confirmEmployeeTrial(call, staff, primary.id, () => jobs.pump())
  call({ op: 'status', staff, status: 'active', rev: 1 })
  call({ op: 'remember', staff, lane: 'post', text: '本周交接批次号为 4628。', pinned: true })
  const { id } = call({
    op: 'create',
    staff,
    lane: 'post',
    title: '核对本周批次',
    text: '本周交接批次号是多少？只回答数字。',
    agent: primary.id,
    nonce: 'shift',
    deadline: Date.now() + 300000,
  }) as { id: string }
  jobs.pump()
  const read = () => call({ op: 'detail', staff, id }) as CaseDetail
  const end = Date.now() + 180000
  while (read().status === 'working' && Date.now() < end) await delay(200)
  const c = read()
  assert.equal(c.status, 'review', c.outputs[0]?.error)
  assert.match(c.outputs[0].answer || '', /4628/)
  assert.deepEqual(c.outputs[0].memoryReferences, ['本周交接批次号为 4628。'])
  const runs = db.runs(team.id).filter((r) => r.staffCase !== trial)
  assert.ok(db.runs(team.id).some((r) => r.staffCase === trial && r.status === 'done'))
  if (process.env.MIRA_TEST_SANDBOX) {
    assert.deepEqual(c.outputs[0].isolation, {
      provider: 'opensandbox',
      state: 'released',
      policyChecked: true,
      harnessCompleted: true,
      engine: 'dsh',
      rounds: 1,
      environment: '标准办公',
    })
    for (const run of runs) {
      assert.equal(run.isolation?.engine, 'dsh')
      assert.equal(run.isolation?.engineVersion, '0.2.3a3')
      assert.equal(run.isolation?.rounds, 1)
    }
  }
  assert.equal(runs.length, 2)
  assert.ok(
    runs.every(
      (r) => r.status === 'done' && r.user === staff && r.staffCase === id && r.commissionedBy === user,
    ),
  )
  assert.equal(runs.find((r) => r.agentId === child.id)!.parent, c.outputs[0].runId)
  call({ op: 'close', staff, id, rev: c.rev, note: '已复核批次号' })
  assert.equal(read().status, 'closed')
  if (process.env.MIRA_TEST_SANDBOX)
    t.diagnostic(
      'MIRA-EVIDENCE ' +
        JSON.stringify({
          test: 'employee',
          matched: c.outputs[0].answer?.match(/4628/)?.[0],
          closed: read().status === 'closed',
          workers: runs.map((r) => ({
            workspace: r.isolation?.worker,
            release: r.isolation?.state,
            tokens: r.tokens,
            dsh: r.isolation?.harnessCompleted,
            policy: r.isolation?.policyChecked,
          })),
        }),
    )
})

test('数字员工续办同一张交接表时，补齐一行仍保留另一行，不再携带原附件', { timeout: 240000 }, async (t) => {
  const db = new Store(':memory:')
  const jobs = new Jobs(setupRuntime(db, t))
  t.after(async () => {
    await jobs.close()
    await unload()
    db.db.close()
  })
  const { user } = db.onboard()
  const { team } = db.state(user)
  const agent = team.agents[0].id
  const call = (x: Action) => jobs.staff.handle(user, { ...x, team: team.id })
  const { id: staff } = call({
    op: 'profile',
    stamp: db.state(user, team.id).staffStamp,
    manager: user,
    name: '小勤',
    department: '门店运营团队',
    title: '交接跟进员',
    duties: '整理每班的交接事项。标记缺失的负责人和时间，交给主管核实。',
    agents: [agent],
  }) as { id: string }
  const { confirmEmployeeTrial } = await import('../helpers/employee-trial.ts')
  await confirmEmployeeTrial(call, staff, agent, () => jobs.pump())
  call({ op: 'status', staff, status: 'active', rev: 1 })
  const { id } = call({
    op: 'create',
    staff,
    lane: 'post',
    title: '早班交接核对',
    agent,
    text: '根据附上的交接细则，用两行列出交接项。林岚明早十点盘点纸袋，冰柜温度需复查但负责人和时间空缺。',
    files: [{ name: '门店交接细则.md', text: readFileSync('examples/门店交接细则.md', 'utf8').trim() }],
    nonce: 'start',
    deadline: Date.now() + 300000,
  }) as { id: string }
  async function review() {
    jobs.pump()
    const read = () => call({ op: 'detail', staff, id }) as CaseDetail
    const end = Date.now() + 90000
    while (read().status === 'working' && Date.now() < end) await delay(100)
    const current = read()
    assert.equal(current.status, 'review', current.outputs.at(-1)?.error)
    return current
  }
  const first = await review()
  assert.match(first.outputs[0].answer || '', /林岚.*(?:10|十).*纸袋/)
  assert.match(first.outputs[0].answer || '', /待确认.*待确认.*冰柜/)
  call({
    op: 'run',
    staff,
    id,
    rev: first.rev,
    agent,
    previous: first.job,
    nonce: 'continue',
    text: '已确认周宁明天上午九点复查冰柜温度。只把上一轮的两条待办更新为包含负责人、时间、事项的两行表格。',
  })
  const continued = await review()
  assert.equal(continued.outputs.length, 2)
  const output = continued.outputs[1]
  assert.equal(output.continued, true)
  assert.deepEqual(output.files, [])
  const rows = (output.answer || '')
    .split('\n')
    .filter((line) => /\|/.test(line) && !/(?:负责人|---)/.test(line))
  assert.equal(rows.length, 2, output.answer)
  assert.match(rows[0], /林岚.*(?:10|十).*纸袋/)
  assert.match(rows[1], /周宁.*(?:9|九).*冰柜/)
  assert.doesNotMatch(rows.join('\n'), /待确认/)
})
