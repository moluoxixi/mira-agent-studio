import test from 'node:test'
import assert from 'node:assert/strict'
import { runtimeVersion, standardEnvironment } from '../../../src/runner/execution.ts'
import type { IsolationRecord } from '../../../src/runner/execution.ts'
import { connectHarness } from '../../../src/runner/harness.ts'
import {
  capabilities,
  negotiate,
  validateCommand,
  type RuntimeChannel,
} from '../../../src/runner/runtime-protocol.ts'
import { digest } from '@mira/server/guards'
import type { Generate } from '../../../src/runner/ports.ts'

const signal = AbortSignal.timeout(60000)
const input: Parameters<Generate>[0] = {
  model: { provider: 'local', id: 'test', ready: true, name: 'test', context: 8192 },
  signal,
  system: '指令',
  text: '问题',
  history: [],
  emit: () => {},
}
const limits = { uid: 65532, cpu: 1, memory: 536870912, pids: 64, network: 'none' }
test('ARCH-04 · 两种执行引擎显式协商能力，旧镜像兼容，未知协议和不完整声明拒绝运行', () => {
  for (const engine of ['dsh', 'codex'] as const) {
    const old = { type: 'ready', engine, version: runtimeVersion[engine], maxRounds: 9, ...limits }
    const audit: IsolationRecord = { state: 'creating' }
    const profile = { ...standardEnvironment, engine }
    negotiate(old, profile, audit)
    assert.equal(audit.protocol, 0)
    const hello = { ...old, protocols: [2, 1], capabilities }
    negotiate(hello, profile, audit)
    assert.equal(audit.protocol, 1)
    for (const change of [
      { protocols: [2] },
      { capabilities: ['model'] },
      { uid: 0 },
      { network: 'bridge' },
      { maxRounds: 10 },
      { version: 'other' },
    ])
      assert.throws(() => negotiate({ ...hello, ...change }, profile, audit))
  }
  assert.throws(() => validateCommand({ type: 'turn', n: 1, payload: '{}', protocol: 1, plan: false }, 1, 9))
  assert.throws(() => validateCommand({ type: 'result', text: '成功', tokens: -1 }, 2, 9))
  assert.throws(() => validateCommand({ type: 'result', text: '成功', tokens: 1 }, 4, 1))
})

test('ARCH-04 · 运行通道只接受本轮原始提议和回答，异常时拒绝后续请求和重复使用', async () => {
  for (const option of ['ok', 'digest', 'action', 'text', 'order', 'abort', 'timeout']) {
    let grants = 0,
      tools = 0
    const op = { action: 'call', name: 'read' }
    const ctl = new AbortController()
    const audit: IsolationRecord = { state: 'active' }
    const pipe: RuntimeChannel = {
      stopped: ctl.signal,
      async receive(_types, _timeout, f) {
        assert.ok(f)
        if (option === 'timeout') throw Error('等待超时')
        if (option === 'abort') ctl.abort()
        if (f.type === 'turn')
          return { type: 'generate', digest: option === 'digest' ? '' : digest(f.payload) }
        return {
          type: grants === 1 ? 'request' : 'done',
          text: option === 'text' ? '已办理' : f.text,
          n: option === 'order' ? 0 : grants,
          action: option === 'action' ? { action: 'call', name: 'other' } : op,
        }
      },
    }
    const generate = connectHarness(
      pipe,
      async () => ({ text: ++grants === 1 ? JSON.stringify(op) : '完成', tokens: 4 }),
      audit,
      standardEnvironment,
      () => false,
    )
    const call = () =>
      generate(input, {
        rounds: 2,
        next: async (v) => {
          tools++
          assert.deepEqual(v, op)
          return '核对结果'
        },
      })
    if (option === 'ok') {
      assert.deepEqual(await call(), { text: '完成', tokens: 8 })
      assert.equal(audit.harnessCompleted, true)
      assert.equal(audit.rounds, 2)
      assert.equal(tools, 1)
    } else {
      await assert.rejects(call)
      assert.equal(tools, 0)
      assert.equal(audit.harnessCompleted, undefined)
      if (['digest', 'abort', 'timeout'].includes(option)) assert.equal(grants, 0)
    }
    await assert.rejects(call)
  }
})
