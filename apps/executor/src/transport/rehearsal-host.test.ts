import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { uid, digest } from '@mira/server/guards'
import { acquireInstance } from '../runner/instance.ts'
import { forgetHost, rehearsalHost } from './rehearsal-host.ts'

test('T40/42 · 来宾启用前须核原始预约，启用后不能用预约替代缺失或被改写的实例回执', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-guest-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ticket = { runId: uid(), instanceId: uid(), ownerEpoch: 1 }
  const key = digest(uid())
  const plan = { ticket, allocationId: uid(), resourceKey: uid(), scope: digest(uid()) }
  const owner = rehearsalHost(dir, key, plan, true)
  const unreserved = mkdtempSync(join(owner.folder, 'guest-'))
  assert.throws(() => owner.opened(unreserved, uid()))
  rmdirSync(unreserved)
  const guest = owner.prepare()
  const opening = join(owner.folder, 'opening')
  const active = join(owner.folder, 'instance.json')
  const reservation = readFileSync(opening)
  const receipt = uid()
  try {
    unlinkSync(opening)
    assert.throws(() => owner.opened(guest, receipt))
    writeFileSync(opening, reservation)
    owner.opened(guest, receipt)
    assert.equal(existsSync(opening), false)
    mkdirSync(join(guest, 'data'), { mode: 0o700 })
  } finally {
    owner.close()
  }
  const replacement = rehearsalHost(dir, key, plan, false)
  try {
    const mark = readFileSync(active)
    unlinkSync(active)
    assert.throws(() => replacement.reconcile(receipt))
    writeFileSync(opening, reservation)
    assert.throws(() => replacement.reconcile(receipt))
    unlinkSync(opening)
    writeFileSync(active, JSON.stringify({ ...JSON.parse(mark.toString()), name: 'guest-abcdef' }))
    assert.throws(() => replacement.reconcile(receipt))
    assert.ok(existsSync(guest))
    writeFileSync(active, mark)
    assert.throws(() => replacement.reconcile(uid()))
    replacement.reconcile(receipt)
    replacement.stopOrphan()
  } finally {
    replacement.close()
  }
  forgetHost(dir, key, ticket)
})

test('T36 · 清理须核验原实例、写入范围及节点与来宾双重停机证据', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-guest-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ticket = { runId: uid(), instanceId: uid(), ownerEpoch: 1 }
  const key = digest(uid())
  const plan = {
    ticket,
    allocationId: uid(),
    resourceKey: uid(),
    scope: digest(uid()),
    providerReceipt: uid(),
  }
  const owner = rehearsalHost(dir, key, plan, true)
  const root = owner.prepare()
  owner.opened(root, plan.providerReceipt)
  const data = join(root, 'data')
  mkdirSync(data, { mode: 0o700 })
  assert.throws(() => rehearsalHost(dir, key, plan, false))
  owner.close()
  for (const wrong of [
    { providerReceipt: uid() },
    { scope: digest(uid()) },
    { ticket: { ...ticket, ownerEpoch: 2 } },
  ]) {
    const denied = rehearsalHost(dir, key, { ...plan, ...wrong }, false)
    try {
      assert.throws(() => denied.stopOrphan())
    } finally {
      denied.close()
    }
  }
  const replacement = rehearsalHost(dir, key, plan, false)
  const running = acquireInstance(data)
  try {
    assert.throws(() => replacement.stopOrphan())
  } finally {
    running.close()
  }
  const file = join(owner.folder, 'instance.json')
  const mark = readFileSync(file)
  writeFileSync(file, JSON.stringify({ ...JSON.parse(mark.toString()), uid: uid() }))
  assert.throws(() => replacement.stopOrphan())
  writeFileSync(file, mark)
  const moved = join(dir, 'unrelated')
  renameSync(root, moved)
  assert.throws(() => replacement.stopOrphan())
  symlinkSync(moved, root)
  assert.throws(() => replacement.stopOrphan())
  assert.equal(existsSync(moved), true)
  unlinkSync(root)
  renameSync(moved, root)
  replacement.stopOrphan()
  replacement.stopOrphan()
  replacement.close()
  assert.equal(existsSync(root), false)
  forgetHost(dir, key, ticket)
  assert.deepEqual(readdirSync(dir), [])
})
