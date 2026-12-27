import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

function checkRecovery(boots) {
  const [original] = boots
  const cut = boots.findIndex((boot) => boot.storage !== original.storage)
  assert.ok(cut > 0, '独立验收缺少从原库切换到恢复库的证明')
  for (const [i, boot] of boots.entries()) {
    assert.equal(boot.install, original.install, '恢复前后必须是同一安装')
    assert.equal(boot.account, original.account, '恢复前后必须是同一账户')
    if (i >= cut) assert.equal(boot.storage, boots[cut].storage, '切换后只能重开恢复库')
  }
  return { originalBoots: cut, restoredBoots: boots.length - cut }
}

function summary({ group, boots, journey }) {
  return {
    ...(group === 'independent' ? { recovery: checkRecovery(boots) } : {}),
    ...(journey ? { journey } : {}),
    pids: boots.map((boot) => boot.pid),
    installations: new Set(boots.map((boot) => boot.install)).size,
    proofSha256: createHash('sha256').update(JSON.stringify(boots)).digest('hex'),
  }
}

function checkJourney(facts, seen) {
  const actual = facts.map(({ receipts, ...tenant }) => ({
    ...tenant,
    receipts: receipts.map(({ operation, receipt, ...outcome }) => {
      for (const id of [operation, receipt]) {
        assert.match(id, /^[a-f0-9]{64}$/)
        assert.ok(!seen.has(id), '连续办理证明复用了操作号或回执号')
        seen.add(id)
      }
      return outcome
    }),
  }))
  const expected = ['ragflow', 'dify', 'fastgpt'].map((source) => ({
    source,
    mode: source === 'dify' ? 'push' : 'manual',
    version: 1,
    payer: 'consumer',
    conflict: [409, 'SUBMISSION_CONFLICT'],
    denied: [
      [404, 'NOT_VISIBLE'],
      [404, 'NOT_VISIBLE'],
    ],
    confirmed: 2,
    stock: 118,
    versions: [1, 2],
    moved: true,
    receipts: [
      {
        delivery: 1,
        received: 1,
        status: 'succeeded',
        before: 120,
        ticketMatched: true,
        auditedReads: { operationId: 1, receiptId: 1 },
        after: 119,
        quantity: 1,
        newAttempt: true,
        newRuns: 1,
        modelCalls: 1,
      },
      {
        delivery: 1,
        received: 1,
        status: 'succeeded',
        before: 119,
        ticketMatched: true,
        auditedReads: { operationId: 1, receiptId: 2 },
        after: 118,
        quantity: 1,
        newAttempt: false,
        newRuns: 0,
        modelCalls: 0,
      },
    ],
  }))
  assert.deepEqual(actual, expected, 'BA62 连续办理与固定预期不符')
}

function checkBoot(boot, backend, run, group) {
  assert.equal(boot.group, group, '不能复用另一组的启动证明')
  assert.equal(boot.backend, backend, '夹具启动的后端与声明不符')
  assert.equal(boot.schemaVersion, 'DB03')
  assert.equal(boot.run, run, '不能借用其他批次的启动证明')
  assert.ok(Number.isSafeInteger(boot.pid) && boot.pid > 0)
  for (const field of ['install', 'storage', 'account'])
    assert.ok(typeof boot[field] === 'string' && boot[field])
}

export function readSuite(raw, { group, backend, run, minimum }) {
  const count = (name) => {
    const rows = [...raw.matchAll(new RegExp('^# ' + name + ' (\\d+)$', 'gm'))]
    assert.equal(rows.length, 1, group + ' 的 ' + name + ' 统计不唯一')
    return Number(rows[0][1])
  }
  const cases = Array.from(raw.matchAll(/^[ \t]*ok \d+ - (.+)$/gm), (m) => m[1])
  const boots = Array.from(raw.matchAll(/^# DB03-PROFILE (\{.+\})$/gm), (m) => JSON.parse(m[1]))
  assert.ok(boots.length, group + ' 缺少独立安装的启动证明')
  for (const boot of boots) checkBoot(boot, backend, run, group)
  assert.ok(minimum > 0 && cases.length >= minimum, group + ' 缺少预期样本')
  assert.equal(new Set(cases).size, cases.length, group + ' 的样本名称重复')
  assert.deepEqual(raw.match(/^1\.\.\d+$/gm), ['1..' + cases.length], group + ' 的测试计划与通过项数不符')
  for (const field of ['pass', 'tests']) assert.equal(count(field), cases.length)
  for (const field of ['fail', 'skipped', 'cancelled', 'todo'])
    assert.equal(count(field), 0, group + ' 出现未通过或未执行的样本')
  if (group === 'independent') checkRecovery(boots)
  if (group !== 'acceptance') return { group, cases, boots }
  const rows = Array.from(raw.matchAll(/^# DB03-JOURNEY (\{.+\})$/gm), (m) => JSON.parse(m[1]))
  assert.equal(rows.length, 1, '需要完整的一次连续办理证据')
  assert.equal(rows[0].backend, backend)
  assert.equal(rows[0].run, run)
  return { group, cases, boots, journey: rows[0].facts }
}

export function compareInstallations(sides, expected, baseline) {
  assert.ok(baseline && expected.length && new Set(expected).size === expected.length)
  assert.deepEqual(
    sides.map((side) => side.backend),
    ['java', 'hono'],
  )
  const [java, hono] = sides
  assert.notEqual(java.run, hono.run)
  const orders = new Set()
  for (const { backend, run, groups, baseline: actual } of sides) {
    assert.equal(actual, baseline, '验收输入已改变')
    assert.deepEqual(
      groups.map((item) => item.group),
      expected,
      '两端必须执行约定的全部组',
    )
    for (const group of groups) {
      assert.ok(group.cases.length && group.boots.length)
      for (const boot of group.boots) checkBoot(boot, backend, run, group.group)
      if (group.group === 'acceptance') checkJourney(group.journey, orders)
    }
  }
  for (const field of ['storage', 'account', 'install', 'pid']) {
    const left = new Set(java.groups.flatMap((group) => group.boots.map((boot) => boot[field])))
    assert.ok(
      !hono.groups.some((group) => group.boots.some((boot) => left.has(boot[field]))),
      '两端复用了 ' + field,
    )
  }
  assert.deepEqual(
    hono.groups.map((group) => group.cases),
    java.groups.map((group) => group.cases),
    '两端通过样本不一致',
  )
  return java.groups.map(({ group, cases }, i) => ({
    group,
    cases,
    java: summary(java.groups[i]),
    hono: summary(hono.groups[i]),
  }))
}
