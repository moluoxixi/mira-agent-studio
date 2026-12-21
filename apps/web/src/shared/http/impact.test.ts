import assert from 'node:assert/strict'
import test from 'node:test'
import { confirmImpact, registerImpactDialog } from './impact.ts'
import type { ImpactPreview } from '@mira/contracts/impact'

test('取消、未挂载或新清单未获确认时，不能向服务器重交旧锁', async (t) => {
  const current: ImpactPreview = { title: '调整工具', items: [], changes: [], changed: false, lock: 'first' }
  t.after(() => registerImpactDialog())
  await assert.rejects(confirmImpact(current), /已取消/)
  registerImpactDialog(async (p) => !p.changed)
  assert.equal(await confirmImpact(current), 'first')
  const changed = { ...current, changed: true, lock: 'second' }
  await assert.rejects(confirmImpact(changed), /已取消/)
  registerImpactDialog(async (p) => p.changed)
  assert.equal(await confirmImpact(changed), 'second')
})
