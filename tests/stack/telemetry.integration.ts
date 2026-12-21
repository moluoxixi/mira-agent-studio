import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Lab, secret } from './engine.ts'
import { launch } from './web.ts'
import { observability } from './observation.ts'
import { traceKey, spanKey } from '../../apps/api/src/infrastructure/telemetry/telemetry.ts'
import { AppError } from '../../apps/api/src/domain/core.ts'
import { emptyConfig } from '@mira/domain/types'

test(
  '两级独立 DSH 协作 → OTLP 收集器 → Langfuse 3 和直连，核对父子关系、用量与隐私',
  { timeout: 420000 },
  async (t) => {
    const lab = new Lab(t)
    const trace = await observability(lab)
    process.env.MIRA_OTLP_URL = trace.collector.url + '/v1/traces'
    lab.after(() => {
      delete process.env.MIRA_OTLP_URL
    })
    const web = await launch(lab)
    const { call, act, job } = web.api(web.team)
    const secretText = secret()
    const publish = async (name: string, child?: string) => {
      const id = await act({
        op: 'agent.save',
        config: {
          ...emptyConfig('local'),
          name,
          prompt: '抄写问题里的核验编号，只输出原文数字。',
          links: child ? [{ id: child, v: 1, brief: '请提取问题中的编号' }] : [],
        },
      })
      await act({ op: 'agent.publish', id, rev: 1, note: '初次试跑', audience: 'team' })
      return id
    }
    const child = await publish('核实细节'),
      agent = await publish('汇总结论', child)
    const task = await call('jobs', {
      op: 'send',
      agent,
      v: 1,
      text: '本次核验编号是 7923，请提供编号。',
      files: [{ name: 'private.txt', text: secretText }],
    })
    const item = await job(task)
    assert.equal(item.status, 'done', item.error)
    await web.db.telemetry!.flush()
    assert.deepEqual(web.db.telemetry!.info(), { mode: 'otlp', online: true, sent: 2, dropped: 0 })
    const rows = web.db.runs(web.team)
    const root = rows.find((r) => r.id === item.runId)!,
      peer = rows.find((r) => r.parent === item.runId)!
    assert.ok(root && peer && peer.trace === root.id && root.tokens > 0 && peer.tokens > 0)
    assert.notEqual(root.isolation!.worker, peer.isolation!.worker)
    assert.equal(root.telemetryId, traceKey(root.id))
    assert.equal(peer.telemetryId, root.telemetryId)
    const view = await trace.read(traceKey(root.id), 2)
    assert.ok(
      view.observations.some(
        (r: any) => r.id === spanKey(peer.id) && r.parentObservationId === spanKey(root.id),
      ),
    )
    assert.ok(view.observations.some((r: any) => r.id === spanKey(root.id) && !r.parentObservationId))
    for (const r of rows) {
      const entry = view.observations.find((v: any) => v.id === spanKey(r.id))
      assert.equal(entry.usage?.total ?? entry.usageDetails?.total, r.tokens)
    }
    for (const word of [
      web.admin.user,
      web.admin.token,
      web.team,
      secretText,
      '核实细节',
      '汇总结论',
      '原文数字',
      '本次核验',
      'private.txt',
      trace.pk,
      trace.sk,
    ])
      assert.ok(!JSON.stringify(view).includes(word))
    t.diagnostic('已从 Langfuse 回读两条执行记录与父子关系，合计 ' + (peer.tokens + root.tokens) + ' Token')
    // A separate application generates its own local trace ID. Use the ID
    // recorded by the actual job, including for an upstream failure.
    await web.stop()
    delete process.env.MIRA_OTLP_URL
    Object.assign(process.env, {
      MIRA_LANGFUSE_URL: trace.web.url,
      MIRA_LANGFUSE_PUBLIC: trace.pk,
      MIRA_LANGFUSE_SECRET: trace.sk,
    })
    lab.after(() => {
      delete process.env.MIRA_LANGFUSE_URL
      delete process.env.MIRA_LANGFUSE_PUBLIC
      delete process.env.MIRA_LANGFUSE_SECRET
    })
    const direct = await launch(new Lab(t), {
      generate: async () => {
        throw new AppError('模拟上游故障 ' + secretText, 502)
      },
    })
    const client = direct.api(direct.team)
    const standalone = await client.act({
      op: 'agent.save',
      config: { ...emptyConfig('local'), name: '故障测试', prompt: '仅提取编号。' },
    })
    await client.act({ op: 'agent.publish', id: standalone, rev: 1, audience: 'team', note: '直连测试' })
    const failed = await client.job(
      await client.call('jobs', { op: 'send', agent: standalone, v: 1, text: '编号 6938' }),
    )
    assert.equal(failed.status, 'error')
    const run = direct.db.runs(direct.team).find((r) => r.id === failed.runId)!
    assert.ok(run.error?.includes(secretText))
    assert.equal(run.isolation?.state, 'released')
    assert.equal(run.telemetryId, traceKey(run.id))
    await direct.db.telemetry!.flush()
    assert.deepEqual(direct.db.telemetry!.info(), { mode: 'langfuse', online: true, sent: 1, dropped: 0 })
    const directView = await trace.read(run.telemetryId!, 1)
    assert.equal(directView.observations[0].id, spanKey(run.id))
    assert.ok(!JSON.stringify(directView).includes(secretText))
    assert.equal(directView.observations[0].level, 'ERROR')
    t.diagnostic(
      'MIRA-EVIDENCE ' +
        JSON.stringify({
          test: 'langfuse',
          childSpans: view.observations.filter((r: any) => r.parentObservationId).length,
          observations: view.observations.length,
          usage: root.tokens + peer.tokens,
          direct: directView.observations[0].level,
        }),
    )
  },
)
