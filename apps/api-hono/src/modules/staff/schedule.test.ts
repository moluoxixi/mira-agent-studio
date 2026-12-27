import assert from 'node:assert/strict'
import { test } from 'node:test'
import { StaffSchedule } from './schedule.ts'

test('record each missed weekday before the last eligible slot across a shutdown', () => {
  const weekdays = new StaffSchedule('weekdays', '08:30', 0)
  const friday = Date.parse('2026-12-25T00:30:00Z')
  const monday = Date.parse('2026-12-28T00:30:00Z')
  assert.deepEqual(weekdays.earlier(friday, Date.parse('2026-12-29T00:30:00Z')), [friday, monday])
  assert.deepEqual(weekdays.earlier(monday, monday), [])
})

test('Beijing slots select the latest occurrence once across weekends and a calendar-year boundary', () => {
  const weekdays = new StaffSchedule('weekdays', '08:30', 0)
  const friday = Date.parse('2026-12-25T00:30:00Z'),
    monday = Date.parse('2026-12-28T00:30:00Z')
  assert.equal(weekdays.latest(monday - 1), friday)
  assert.equal(weekdays.latest(monday), monday)
  assert.equal(weekdays.next(friday), monday)
  assert.equal(weekdays.next(monday - 1), monday)
  assert.equal(weekdays.next(monday), Date.parse('2026-12-29T00:30:00Z'))
  assert.equal(new StaffSchedule('weekly', '08:30', 1).next(friday), monday)
  assert.equal(new StaffSchedule('daily', '00:10', 0).next(friday), Date.parse('2026-12-25T16:10:00Z'))
  assert.equal(new StaffSchedule('weekly', '00:10', 5).next(friday), Date.parse('2026-12-31T16:10:00Z'))
  assert.throws(() => new StaffSchedule('daily', '24:01', 0))
  assert.throws(() => new StaffSchedule('weekly', '18:00', 0))
  assert.throws(() => new StaffSchedule('daily', '18:00', 5))
})
