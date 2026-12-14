import { allowDestination } from '../fixtures/allow-destination.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Lab } from './engine.ts'
import { inference } from './inference.ts'
import { launch } from './web.ts'
import { emptyConfig } from '../../shared/types.ts'

test(
  '真实 Web → 独立 DSH → LiteLLM 的 Responses 和 Chat 两条链路 → 本机 Qwen 流式生成',
  { timeout: 390000 },
  async (t) => {
    const lab = new Lab(t)
    const gateway = await inference(lab)
    const web = await launch(lab)
    const { act, call, job } = web.api(web.team)
    const auth = await fetch(gateway.url + '/models', {
      headers: { Authorization: 'Bearer ' + gateway.master },
    })
    assert.equal(auth.status, 200)
    assert.ok((await auth.json()).data.some((m: any) => m.id === 'mira-local'))
    const unauthorized = await fetch(gateway.url + '/models')
    assert.ok([401, 403].includes(unauthorized.status))
    await unauthorized.body?.cancel()
    for (const kind of ['responses', 'chat']) {
      const model = await act({
        op: 'connector.save',
        name: '网关 ' + kind,
        kind,
        url: gateway.url,
        model: 'mira-local',
        key: gateway.master,
        context: 8192,
        inputPrice: 1,
        outputPrice: 2,
      })
      await allowDestination((x) => call('egress', x), model, 'model')
      await act({ op: 'model.update', models: [model], defaultModel: model })
      const config = {
        ...emptyConfig(model),
        name: kind + ' 测试',
        prompt: '提取用户输入中的核验编号，只返回原始数字。',
      }
      const id = await act({ op: 'agent.save', config })
      await act({ op: 'agent.publish', id, rev: 1, note: '首次发布', audience: 'team' })
      const code = kind === 'chat' ? '4561' : '9735'
      const task = await call('jobs', {
        op: 'send',
        agent: id,
        v: 1,
        text: '本次核验编号是 ' + code + '，请给出核验编号。',
      })
      const item = await job(task)
      const data = gateway.requests.at(-1)
      assert.equal(item.status, 'done', (item.error || '') + ' · ' + (data?.path || '未到达推理端'))
      assert.ok(item.answer.includes(code))
      assert.ok(data)
      assert.ok(
        data.input.includes(config.prompt) &&
          data.input.includes(code) &&
          !data.input.includes(gateway.master),
      )
      assert.ok(data.ok && data.deltas > 0)
      const r = web.db.runs(web.team).find((r) => r.id === item.runId)!
      assert.ok(
        r.isolation?.harnessCompleted && r.isolation.state === 'released' && r.isolation.policyChecked,
      )
      assert.ok(r.tokens > 0 && r.inputTokens && r.outputTokens && r.cost)
      assert.ok(!r.estimated, '应使用网关返回的真实 Token 计数')
      t.diagnostic(kind + ' · ' + r.tokens + ' Token · ' + data.deltas + ' 次输出')
    }
    assert.deepEqual(
      gateway.requests.map((x) => [x.path, x.deltas > 0, x.ok]),
      [
        ['/v1/responses', true, true],
        ['/v1/chat/completions', true, true],
      ],
    )
  },
)
