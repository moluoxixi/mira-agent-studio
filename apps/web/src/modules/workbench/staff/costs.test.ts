import test from 'node:test'
import assert from 'node:assert/strict'
import { benchmark, measuredTime, savings, type CaseCost } from './costs.ts'

test('T31 岗位基准按北京时间核实已结束样本，保留零工时与未录的区别', () => {
  const input = {
    from: '2025-01-01T08:00',
    to: '2025-01-02T08:00',
    samples: '3',
    minutes: '6.25',
    proof: '内部审批单 12',
  }
  const now = Date.UTC(2025, 0, 3)
  assert.deepEqual(benchmark(input, now), {
    sampleFrom: Date.UTC(2025, 0, 1),
    sampleTo: Date.UTC(2025, 0, 2),
    samples: 3,
    durationMs: 375000,
    proof: input.proof,
  })
  assert.equal(measuredTime('0'), 0)
  for (const invalid of ['', '-1', '.', '1e3', 'Infinity']) assert.equal(measuredTime(invalid), undefined)
  for (const patch of [{ to: input.from }, { from: '2024-02-31T08:00' }, { samples: '1.2' }, { proof: ' ' }])
    assert.equal(benchmark({ ...input, ...patch }, now), undefined)
  assert.equal(benchmark(input, 1), undefined)
})

test('T31 缺独立工时、未结算或待核费用时，页面拒绝把账单当成人工节省', () => {
  const record: CaseCost = {
    caseId: 'case',
    rounds: 2,
    stage: 'measured',
    pending: 0,
    unpriced: 0,
    mainE8: 50,
    toolE8: 10,
    collaborationE8: 5,
    amountE8: 65,
    durationMs: 120000,
    reviewMs: 60000,
    baselineVersion: 3,
    estimatedSavingMs: 60000,
  }
  assert.equal(savings(record), 60000)
  assert.equal(savings({ ...record, reviewMs: 180000, estimatedSavingMs: -60000 }), -60000)
  for (const patch of [
    { pending: 1 },
    { unpriced: 1 },
    { stage: 'open' as const },
    { baselineVersion: undefined },
    { durationMs: undefined },
    { reviewMs: undefined },
    { estimatedSavingMs: 5000 },
    { amountE8: 64 },
  ])
    assert.equal(savings({ ...record, ...patch }), undefined)
})
