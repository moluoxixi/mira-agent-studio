import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { compareInstallations, readSuite } from '../../tools/verify/platform-evidence.mjs'

const sample = {
  group: 'acceptance',
  backend: 'java',
  schemaVersion: 'DB03',
  run: 'java-1',
  install: 'a',
  storage: 'db-a',
  account: 'a',
  pid: 301,
}
const facts = (backend) =>
  ['ragflow', 'dify', 'fastgpt'].map((source, i) => {
    const tag = (label) => createHash('sha256').update([backend, source, label].join('/')).digest('hex')
    return {
      source,
      mode: i === 1 ? 'push' : 'manual',
      version: 1,
      payer: 'consumer',
      versions: [1, 2],
      moved: true,
      conflict: [409, 'SUBMISSION_CONFLICT'],
      denied: [
        [404, 'NOT_VISIBLE'],
        [404, 'NOT_VISIBLE'],
      ],
      confirmed: 2,
      stock: 118,
      receipts: [0, 1].map((index) => ({
        operation: tag('op' + index),
        receipt: tag('receipt' + index),
        ticketMatched: true,
        auditedReads: { operationId: 1, receiptId: index + 1 },
        delivery: 1,
        received: 1,
        status: 'succeeded',
        quantity: 1,
        before: 120 - index,
        after: 119 - index,
        newAttempt: index === 0,
        newRuns: 1 - index,
        modelCalls: 1 - index,
      })),
    }
  })
const tap = (proof = sample) => `TAP version 13
# DB03-PROFILE ${JSON.stringify(proof)}
# DB03-JOURNEY ${JSON.stringify({ backend: proof.backend, run: proof.run, facts: facts(proof.backend) })}
ok 1 - fixed outcome
1..1
# tests 1
# pass 1
# fail 0
# skipped 0
# cancelled 0
# todo 0
`
const input = { group: 'acceptance', backend: 'java', run: 'java-1', minimum: 1 }
const group = (backend) =>
  readSuite(
    tap({
      ...sample,
      backend,
      run: backend + '-1',
      install: backend,
      storage: 'db-' + backend,
      account: backend,
      pid: backend === 'java' ? 301 : 302,
    }),
    { ...input, run: backend + '-1', backend },
  )
const left = { backend: 'java', run: 'java-1', baseline: 'one', groups: [group('java')] }
const right = { backend: 'hono', run: 'hono-1', baseline: 'one', groups: [group('hono')] }
test('T18 | no certificate for an empty group, skipped sample or unrelated boot', () => {
  assert.equal(readSuite(tap(), input).cases.length, 1)
  for (const bad of [
    tap().replace('skipped 0', 'skipped 1'),
    tap().replace('ok 1', 'not ok 1'),
    tap().replace('tests 1', 'tests 2'),
    tap().replace(/^# DB03-PROFILE.+$/m, ''),
    tap().replace(/^# DB03-JOURNEY.+$/m, ''),
    tap().replace('"run":"java-1","facts"', '"run":"other","facts"'),
    tap({ ...sample, backend: 'hono' }),
    tap({ ...sample, run: 'yesterday' }),
    tap({ ...sample, schemaVersion: 'legacy' }),
    tap({ ...sample, group: 'enterprise' }),
    tap({ ...sample, account: '' }),
    tap().replace('todo 0', 'todo 1'),
  ])
    assert.throws(() => readSuite(bad, input))
  assert.throws(() => readSuite(tap(), { ...input, minimum: 2 }))
  const padded = tap()
    .replace('1..1', 'ok 2 - fixed outcome\n1..2')
    .replace('tests 1', 'tests 2')
    .replace('pass 1', 'pass 2')
  assert.throws(() => readSuite(padded, { ...input, minimum: 2 }), /重复/)
  assert.throws(() => readSuite(tap().replace('1..1', '1..2'), input))
  assert.throws(() => readSuite(tap() + '# fail 1\n', input))
  const independent = { ...input, group: 'independent' }
  const boot = { ...sample, group: independent.group }
  const replay = (...changes) => {
    const restart = (change, i) =>
      '# DB03-PROFILE ' + JSON.stringify({ ...boot, pid: boot.pid + i + 1, ...change })
    const raw = tap(boot).replace(/^# DB03-JOURNEY.+$/m, changes.map(restart).join('\n'))
    return readSuite(raw, independent)
  }
  const restored = { storage: 'restored' }
  assert.throws(() => replay({}), /恢复库/)
  assert.throws(() => replay(restored, {}), /恢复库/)
  assert.throws(() => replay({ ...restored, install: 'other' }), /安装/)
  assert.throws(() => replay({ ...restored, account: 'other' }), /账户/)
  assert.equal(replay({}, restored, restored).boots.length, 4)
})
test('BA64 | changing both reports to the same wrong decision, lost receipt or duplicated charge cannot pass', () => {
  for (const change of [
    (row) => {
      row.conflict[0] = 403
    },
    (row) => {
      row.denied[0] = [200, 'OK']
    },
    (row) => row.receipts.pop(),
    (row) => {
      row.receipts[1].receipt = row.receipts[0].receipt
    },
    (row) => {
      row.receipts[1].modelCalls = 1
    },
    (row) => {
      row.receipts[1].auditedReads.receiptId = 1
    },
    (row) => {
      row.receipts[0].delivery = 2
    },
    (row) => {
      row.versions = [1, 1]
    },
    (row) => {
      row.moved = false
    },
    (row) => {
      row.stock = 117
    },
  ]) {
    const copies = structuredClone([left, right])
    for (const copy of copies) change(copy.groups[0].journey[0])
    assert.throws(() => compareInstallations(copies, ['acceptance'], 'one'))
  }
  const borrowed = structuredClone(right)
  borrowed.groups[0].journey = left.groups[0].journey
  assert.throws(() => compareInstallations([left, borrowed], ['acceptance'], 'one'))
})
test('T18 | two independent installations, one complete sample set, no borrowed proof or storage', () => {
  const verify = (a, b) => compareInstallations([a, b], ['acceptance'], 'one')
  const [result] = verify(left, right)
  assert.deepEqual(result.cases, ['fixed outcome'])
  assert.deepEqual(result.java.pids, [301])
  assert.deepEqual(result.hono.pids, [302])
  assert.equal(result.hono.installations, 1)
  assert.match(result.java.proofSha256, /^[0-9a-f]{64}$/)
  assert.doesNotMatch(JSON.stringify(result), /storage|account|db-java|db-hono/)
  assert.throws(() => compareInstallations([left], ['acceptance'], 'one'))
  assert.throws(() => compareInstallations([left, right], ['jobs', 'acceptance'], 'one'))
  for (const wrong of [
    left,
    { ...right, groups: [] },
    { ...right, groups: left.groups },
    { ...right, baseline: 'other' },
    { ...right, groups: [{ ...right.groups[0], cases: ['another'] }] },
    { ...right, run: left.run },
  ]) {
    assert.throws(() => verify(left, wrong))
  }
  for (const key of ['storage', 'account', 'install', 'pid']) {
    const duplicate = structuredClone(right)
    duplicate.groups[0].boots[0][key] = left.groups[0].boots[0][key]
    assert.throws(() => verify(left, duplicate))
  }
})
