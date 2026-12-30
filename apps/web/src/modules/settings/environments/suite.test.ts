import test from 'node:test'
import assert from 'node:assert/strict'
import {
  checkSuite,
  checkpointLabel,
  publishReason,
  runtimeBindings,
  runtimeCatalog,
  suiteReason,
  suiteChange,
  type Suite,
} from './suite.ts'

test('T37 · 区分旧版已确认和候选缺口，不把未确认版本显示为已恢复', () => {
  assert.match(checkpointLabel('empty', 0), /尚无/)
  assert.match(checkpointLabel('confirmed', 1), /V1.*确认/)
  assert.match(checkpointLabel('pending', 1), /V2.*待/)
  assert.match(checkpointLabel('gap', 1), /V2.*缺口.*V1.*不自动/)
  assert.throws(() => checkpointLabel('confirmed', 0))
  assert.throws(() => checkpointLabel('gap', -1))
})

const sample: Suite = {
  suiteId: 'E3',
  provider: 'fast',
  engine: 'codex',
  revision: 3,
  timeoutSeconds: 600,
  saveReserveSeconds: 30,
  idleDestroySeconds: 0,
  evidence: 'simulated',
  published: false,
  canBind: false,
  recheck: 'none',
  checkNo: 1,
  sequence: 0,
  expiresAt: Date.now() + 60000,
}
test('T35 | 组合状态与恢复提示由相同的证据和复查步骤决定', () => {
  assert.match(suiteReason(sample, true), /本地演练套件/)
  assert.match(suiteReason(sample, false), /双节点 Fast/)
  assert.match(suiteReason({ ...sample, provider: 'aliyun', suiteId: 'E1' }, true), /云端/)
  assert.match(suiteReason({ ...sample, evidence: 'expired' }, true), /过期/)
  assert.equal(suiteReason({ ...sample, published: true, canBind: true }, true), '')
  const phases = {
    create: /发起本地演练/,
    running: /排队/,
    restore: /跨节点恢复演练/,
    ready: /原绑定不恢复/,
    blocked: /已失效/,
  }
  for (const recheck of ['create', 'running', 'restore', 'ready', 'blocked'] as const)
    assert.match(suiteReason({ ...sample, evidence: 'withdrawn', recheck }, true), phases[recheck])
})

test('T35 | 绑定摘要拒绝错误安装、云端组合和缺失检查号', () => {
  const selected = { environmentId: 'stock', suiteId: 'E3', revision: 1 }
  const check = (overrides = {}, rehearsal = true) =>
    runtimeBindings({ rehearsal, bindings: [{ ...selected, ...overrides }] })
  assert.deepEqual(check(), [selected])
  assert.throws(() => check({}, false))
  assert.throws(() => check({ suiteId: 'E1' }))
  assert.throws(() => check({ revision: 0 }))
  assert.throws(() => check({ sequence: 3 }))
  assert.throws(() => check({ checkNo: 2 }))
})

test('T17/19 | 仅允许绑定当前安装已发布的组合，模拟证据不能用于云端', () => {
  assert.equal(publishReason(sample, true), false)
  assert.match(String(publishReason(sample, false)), /演练|现场/)
  assert.ok(publishReason({ ...sample, suiteId: 'E1', provider: 'aliyun' }, true))
  assert.ok(publishReason({ ...sample, evidence: 'expired' }, true))
  assert.ok(checkSuite({ ...sample, idleDestroySeconds: 1 }))
  assert.ok(checkSuite({ ...sample, timeoutSeconds: 45 }))
  assert.ok(checkSuite({ ...sample, saveReserveSeconds: 600 }))
  assert.equal(checkSuite(sample), false)
  assert.deepEqual(suiteChange(sample), {
    suiteId: 'E3',
    expectedRevision: 3,
    timeoutSeconds: 600,
    saveReserveSeconds: 30,
    idleDestroySeconds: 0,
  })
})
test('T35 | 目录拒绝错误配对和伪造准入，也能识别有效的较早修订', () => {
  const catalog = {
    rehearsal: true,
    bindings: [{ environmentId: 'test', suiteId: 'E3', revision: 1 }],
    suites: [
      { ...sample, suiteId: 'E1', provider: 'aliyun' },
      { ...sample, suiteId: 'E2', engine: 'dsh', provider: 'aliyun' },
      sample,
      { ...sample, suiteId: 'E4', engine: 'dsh' },
    ],
  }
  assert.equal(runtimeCatalog(catalog).bindings[0].revision, 1)
  const withdrawn = { ...sample, evidence: 'withdrawn', recheck: ['create'], sequence: 1 }
  assert.throws(() =>
    runtimeCatalog({ ...catalog, suites: catalog.suites.map((s) => (s === sample ? withdrawn : s)) }),
  )
  for (const recheck of [undefined, 'unknown']) {
    assert.throws(() =>
      runtimeCatalog({ ...catalog, suites: catalog.suites.map((s) => ({ ...s, recheck })) }),
    )
  }
  assert.throws(() => runtimeCatalog({ ...catalog, suites: [...catalog.suites, sample] }))
  assert.throws(() =>
    runtimeCatalog({ ...catalog, suites: catalog.suites.map((v) => ({ ...v, engine: 'dsh' })) }),
  )
  assert.throws(() =>
    runtimeCatalog({
      ...catalog,
      suites: catalog.suites.map((v) => ({ ...v, published: true, canBind: true })),
    }),
  )
  assert.throws(() => runtimeCatalog({ ...catalog, rehearsal: false }))
})

test('T35 | 同一修订仅在两次节点演练完成后可重新发布，旧证据和云端组合不可借用', () => {
  const base = {
    ...sample,
    sequence: 2,
    checkNo: 2,
    expiresAt: Date.now() + 60000,
    evidence: 'withdrawn' as const,
  }
  for (const recheck of ['create', 'running', 'restore', 'blocked'] as const) {
    assert.ok(publishReason({ ...base, recheck }, true))
  }
  assert.equal(publishReason({ ...base, recheck: 'ready' }, true), false)
  assert.ok(publishReason({ ...base, recheck: 'ready', expiresAt: 1 }, true))
  assert.ok(publishReason({ ...base, recheck: 'ready' }, false))
  assert.ok(publishReason({ ...base, provider: 'aliyun', suiteId: 'E1', recheck: 'ready' }, true))
})
