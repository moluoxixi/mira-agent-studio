import assert from 'node:assert/strict'
import test from 'node:test'
import { scheduleReason } from './presentation.ts'

test('预约在编辑时和提交瞬间共用时限，精确到 365 天，允许清除预约', () => {
  const now = Date.parse('2026-01-01T00:00:00Z')
  const fmt = (offset: number) => new Date(now + offset).toISOString()
  const year = 365 * 86400000
  assert.equal(scheduleReason('', now, true), '')
  assert.notEqual(scheduleReason('', now), '')
  assert.notEqual(scheduleReason('invalid', now, true), '')
  assert.equal(scheduleReason(fmt(year), now), '')
  assert.match(scheduleReason(fmt(year + 1), now), /365/)
  assert.equal(scheduleReason(fmt(60000), now), '')
  assert.notEqual(scheduleReason(fmt(60000), now + 60000), '')
})
