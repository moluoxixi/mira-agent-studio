import { allowDestination } from '../fixtures/allow-destination.ts'
import { test } from 'node:test'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import assert from 'node:assert/strict'
import { Lab, secret, until, docker } from './engine.ts'
import { contextForge } from './forge.ts'
import { deployed } from './deployed.ts'
import { knowledge } from './ragflow.ts'
import { observability } from './observation.ts'
import { inference } from './inference.ts'
import { emptyConfig } from '@mira/domain/types'
import { traceKey } from '../../apps/api/src/infrastructure/telemetry/telemetry.ts'
import type { PlatformInfo } from '@mira/domain/web'

// Three temporary networks keep application, RAG and trace databases independent.
test(
  '全套 Web 联调，员工从登录、编写、审核、调用、追踪到服务重启后回读结果和下架',
  { timeout: 1000000 },
  async (t) => {
    const observe = new Lab(t),
      docs = new Lab(t),
      app = new Lab(t)
    const trace = await observability(observe)
    const rag = await knowledge(docs)
    const threshold = '南区门店牛奶库存低于 47 瓶时需要补货。'
    const dataset = await rag.create('门店补货手册', threshold)
    const stocks = new Map<string, string>()
    const businessGrants = new Set<string>()
    let verifyUser: (token: string) => Promise<string> = async () => {
      throw Error('业务系统尚未就绪')
    }
    const forge = await contextForge(app, t, { verify: (token) => verifyUser(token), acl: stocks })
    const web = await deployed(app, trace.collector.url, forge.url)
    const jwks = createRemoteJWKSet(new URL(web.issuer + '/protocol/openid-connect/certs'))
    verifyUser = async (token) => {
      const { payload } = await jwtVerify(token, jwks, {
        algorithms: ['RS256'],
        issuer: web.issuer,
        audience: 'stock',
        requiredClaims: ['sub', 'iat', 'exp', 'azp'],
        maxTokenAge: 300,
      })
      assert.equal(payload.azp, 'mira-web')
      assert.ok(payload.exp! - payload.iat! <= 300)
      assert.ok(payload.aud === 'stock' || (Array.isArray(payload.aud) && payload.aud.length === 1))
      businessGrants.add(token)
      return payload.sub!
    }
    stocks.set(web.subjects.clerk, '61')
    stocks.set(web.subjects.lead, '92')
    const model = await inference(app)
    const sites = await Promise.all(
      [app, docs, observe].map(async (group) => {
        const ids = await docker('ps', '-q', '--filter', 'label=io.mira.lab=' + group.label)
        return ids ? ids.split('\n').length : 0
      }),
    )
    assert.deepEqual(sites, [8, 6, 7])
    const { base, team, admin: operator } = web
    const view = async (): Promise<PlatformInfo> => operator.call('platform', { op: 'list' })
    const first = await view()
    assert.ok(first.sandbox?.mode === 'opensandbox' && first.sandbox?.online)
    assert.ok(first.storage?.objects && first.storage.online && first.queue?.online)
    assert.ok(first.bao && first.oidc && first.broker && first.telemetry?.mode === 'otlp')
    const provider = await operator.act({
      op: 'connector.save',
      kind: 'responses',
      name: '本机网关',
      url: model.url,
      key: model.master,
      model: 'mira-local',
      context: 8192,
      inputPrice: 1,
      outputPrice: 2,
    })
    const stock = await operator.act({
      op: 'connector.save',
      kind: 'mcp',
      name: '门店库存',
      url: forge.url,
      key: forge.access,
      target: 'stock',
      viaContextForge: true,
    })
    const handbook = await operator.act({
      op: 'connector.save',
      kind: 'ragflow',
      name: '南区制度',
      url: rag.url,
      key: rag.key,
      datasets: [dataset],
    })
    await operator.call('action', { op: 'service.add', source: stock }, 403)
    const { api: author, actor: editor } = await web.user('manager', 'editor')
    const { api: member, actor: clerk } = await web.user('clerk', 'member')
    const { api: admin, actor: lead } = await web.user('lead', 'publisher')
    const libraryId = await operator.act({ op: 'kb.attach', source: handbook, confirmed: true })
    const library = (await operator.state()).team.services.find((s) => s.id === libraryId)!
    const source = { id: library.id, caps: library.allowed }
    await operator.act({
      op: 'kb.policy',
      id: library.id,
      at: library.at,
      scope: 'selected',
      revision: 0,
      wholeConfirmed: true,
      grants: [lead, editor, clerk].map((m) => ({ id: m.user, level: 'search' })),
    })
    await operator.act({ op: 'team.transfer', id: lead.user })
    assert.equal((await admin.state()).role, 'owner')
    await admin.call('platform', { op: 'list' }, 403)
    await admin.act({ op: 'model.update', models: [provider], defaultModel: provider })
    await allowDestination((x) => admin.call('egress', x), provider, 'model')
    await allowDestination((x) => admin.call('egress', x), handbook, 'search')
    const service = await admin.grant(stock, true)
    await admin.call('action', { op: 'kb.attach', source: handbook, confirmed: true }, 403)
    const question = '门店牛奶库存低于多少瓶时需要补货？'
    await until(
      '可用的门店制度',
      async () =>
        JSON.stringify(await admin.call('knowledge', { op: 'search', id: source.id, question })).includes(
          '47',
        ),
      30000,
      1000,
    )
    const child = await admin.act({
      op: 'agent.save',
      config: { ...emptyConfig(provider), name: '问题核对', prompt: '只返回用户希望查询的商品名称。' },
    })
    await admin.act({ op: 'agent.publish', id: child, rev: 1, audience: 'team', note: '发布只读协作助手' })
    await admin.act({ op: 'policy.update', review: true, tests: true })
    await member.call('state', { team: web.other }, 403)
    await member.call('action', { op: 'agent.save', config: emptyConfig(provider) }, 403)
    const prompt = '请根据引用的门店制度和本次查询作答，保留原文中的数字。'
    await author.act({ op: 'prompt.save', name: '门店核对', body: prompt, scope: 'team' })
    const skill = await author.act({
      op: 'skill.save',
      name: '补货核对',
      slug: 'restock-check',
      description: '保留瓶数和货号',
      content: '先摘录制度里的补货条件。如果提供了实际库存，请抄写它。',
      scope: 'team',
    })
    const config = {
      ...emptyConfig(provider),
      name: '门店补货分析',
      prompt,
      skills: [{ id: skill, v: 1 }],
      services: [source, service],
      links: [{ id: child, v: 1, brief: '提取涉及的商品' }],
    }
    const id = await author.act({ op: 'agent.save', config })
    const release = {
      op: 'agent.review',
      id,
      rev: 1,
      reviewer: lead.user,
      audience: 'team',
      note: '核实补货条件',
    }
    await author.call('action', release, 400)
    const preview = await fetch(base + '/api/run', {
      method: 'POST',
      headers: {
        Origin: base,
        'Content-Type': 'application/json',
        Cookie: '__Host-mira_session=' + editor.token,
        'X-Mira-User': editor.user,
      },
      body: JSON.stringify({ team, id, mode: 'draft', rev: 1, text: question }),
      signal: AbortSignal.timeout(148000),
    })
    assert.equal(preview.status, 200)
    const events = (await preview.text())
      .trim()
      .split('\n')
      .map((row) => JSON.parse(row))
    assert.equal(events.at(-1).type, 'done', events.at(-1).message)
    assert.match(events.at(-1).text, /47/)
    assert.equal(forge.upstream.calls.length, 0)
    const review = await author.act(release)
    await author.call('action', { op: 'review.decide', id: review, status: 'approved' }, 403)
    // The former owner still holds a publisher role but was not assigned this review.
    await operator.call('action', { op: 'review.decide', id: review, status: 'approved' }, 403)
    await admin.act({ op: 'review.decide', id: review, status: 'approved' })
    const operation = { service: service.id, cap: service.caps[0], args: { code: 'C58' } }
    const input = {
      op: 'send',
      agent: id,
      v: 1,
      operation,
      text: '门店牛奶库存低于多少瓶时需要补货？请同时查询 C58 的库存。',
      nonce: secret(),
      files: [{ name: '门店.txt', text: '门店牛奶的商品编码是 C58。' }],
    }
    await member.call('jobs', input, 400, 'retry-admission')
    const job = await member.call('jobs', { ...input, confirmed: true }, 200, 'retry-admission')
    assert.equal(forge.upstream.calls.length, 0)
    assert.equal((await admin.state()).badge?.tasks, 1)
    assert.equal((await admin.call('jobs', { op: 'list', session: job.session })).items.length, 0)
    await member.call('jobs', { op: 'approve', id: job.id }, 403)
    await admin.call('jobs', {
      op: 'approve',
      id: job.id,
      proof: (await admin.call('jobs', { op: 'inspect', id: job.id })).proof,
    })
    const result = await member.job(job)
    assert.equal(result.status, 'done', result.error)
    assert.match(result.answer, /47/)
    assert.match(result.answer, /61/)
    assert.ok(result.evidence?.some((e) => e.text.includes(threshold)))
    assert.deepEqual(forge.upstream.calls, [{ subject: web.subjects.clerk, code: 'C58', allowed: true }])
    assert.ok(businessGrants.size > 0)
    assert.doesNotMatch(result.answer, /92/)
    assert.ok(result.skills.some((s) => s.includes('补货核对')))
    const turn = model.requests.at(-1)!
    assert.ok(
      turn.input.includes('61') &&
        turn.input.includes('47') &&
        turn.input.includes(prompt) &&
        turn.input.includes('先摘录制度'),
    )
    assert.equal(model.requests.length, 4)
    assert.ok(model.requests.every((r) => r.path === '/v1/responses' && r.deltas > 0 && r.ok))
    const state = await admin.state()
    assert.equal(state.runs.length, 4)
    assert.equal(new Set(state.runs.map((r) => r.isolation?.worker)).size, 4)
    assert.ok(
      state.runs.every(
        (r) =>
          r.isolation?.policyChecked &&
          r.isolation.harnessCompleted &&
          r.isolation.state === 'released' &&
          r.tokens > 0,
      ),
    )
    const parent = state.runs.find((r) => r.id === result.runId)!
    assert.equal(parent.user, clerk.user)
    assert.ok(state.runs.some((r) => r.parent === parent.id && r.trace === parent.id))
    const observed = await trace.read(traceKey(parent.id), 2)
    const status = await view()
    assert.ok(status.queue?.delivered === 1 && status.telemetry?.sent === 4 && status.telemetry.dropped === 0)
    assert.ok(status.sandbox?.active === 0 && status.sandbox.cleanup === 0)
    const all = JSON.stringify([observed, state, result, turn.input])
    for (const sensitive of [
      model.master,
      forge.access,
      forge.key,
      rag.key,
      trace.pk,
      trace.sk,
      editor.token,
      clerk.token,
      lead.token,
      forge.admin,
      ...businessGrants,
    ])
      assert.ok(!all.includes(sensitive))
    assert.ok(!JSON.stringify(observed).includes('牛奶'))
    t.diagnostic(
      '真实 HTTPS 进程 · 3 名企业用户 · 双人发布和任务批准 · 4 个独立工作区 · 4 条推理和追踪 · 1 次本人授权的网关查询',
    )
    await web.restart()
    const recovered = await member.job(job)
    assert.equal(recovered.answer, result.answer)
    assert.deepEqual(recovered.files, input.files)
    assert.equal(forge.upstream.calls.length, 1)
    assert.equal((await view()).queue?.delivered, 0)
    await admin.act({
      op: 'agent.offline',
      id,
      rev: (await admin.state()).team.agents.find((a) => a.id === id)!.rev,
    })
    assert.equal((await member.call('jobs', { op: 'list', session: job.session })).items.length, 0)
    await member.call('jobs', { ...input, nonce: secret(), confirmed: true }, 403, 'retry-admission')
    assert.equal((await member.call('jobs', { op: 'list', session: job.session })).items.length, 0)
    assert.equal((await view()).queue?.delivered, 0)
    assert.equal(forge.upstream.calls.length, 1)
    t.diagnostic(
      'MIRA-EVIDENCE ' +
        JSON.stringify({
          test: 'combined',
          services: { application: sites[0], knowledge: sites[1], observability: sites[2] },
          stockCallsAfterRestart: forge.upstream.calls.length,
          enterpriseUsers: new Set([lead.user, editor.user, clerk.user]).size,
          submitterVerified: forge.upstream.calls[0].subject === web.subjects.clerk,
          verifiedValues: ['47', '61'].filter((x) => result.answer.includes(x)),
          records: state.runs.map((r) => ({
            workspace: r.isolation?.worker,
            release: r.isolation?.state,
            policy: r.isolation?.policyChecked,
            dsh: r.isolation?.harnessCompleted,
            tokens: r.tokens,
          })),
          queueDeliveries: status.queue?.delivered,
          observations: observed.observations.length,
          tracesSent: status.telemetry?.sent,
          tracesDropped: status.telemetry?.dropped,
          workersStillActive: status.sandbox?.active,
          pendingCleanup: status.sandbox?.cleanup,
          restoredAttachments: recovered.files?.length,
        }),
    )
  },
)
