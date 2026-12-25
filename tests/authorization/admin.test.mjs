import { backends } from '../platform/fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reviewWorkspace } from './workbench.mjs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { portalClient } from './stack.mjs'
import { random, sha } from './support.mjs'

for (const backend of backends)
  test(backend + ' AC13/61/65/66 管理端试连不取票，政策独立复核并绑定待审内容', async (t) => {
    const { s, author, reviewer } = await reviewWorkspace(t, backend)
    const before = (await author({ op: 'status' })).data
    const check = await author({ op: 'probe' })
    assert.equal(check.status, 200)
    assert.deepEqual(check.data.checks, { login: true, mcp: true, warehouse: true, writeReuse: false })
    assert.equal(s.count('dispatch'), 0)
    assert.equal(s.gdb.prepare("SELECT count(*) AS n FROM audit WHERE kind='issued'").get().n, 0)
    const revise = (rules) => author({ op: 'propose', rules, version: before.version })
    const rules = before.rules
    assert.notEqual((await revise(rules.slice(1))).status, 200)
    assert.notEqual((await revise([...rules, rules[0]])).status, 200)
    assert.notEqual((await revise([{ ...rules[0], digest: random() }, ...rules.slice(1)])).status, 200)
    const idx = rules.findIndex((r) => r.mode === 'user' && r.action === 'stock.read')
    rules[idx].cache = 22
    const draft = (await revise(rules)).data.pending
    const command = { op: 'approve', version: draft.version, digest: draft.digest }
    assert.equal((await author(command)).status, 403)
    assert.equal((await reviewer({ ...command, digest: random() })).status, 409)
    assert.equal((await reviewer({ ...command, op: 'reject' })).data.pending, null)
    rules[idx].cache = 23
    const next = (await revise(rules)).data.pending
    assert.equal((await reviewer(command)).status, 409)
    const active = await reviewer({ ...command, version: next.version, digest: next.digest })
    assert.equal(active.status, 200)
    assert.equal(active.data.pending, null)
    assert.equal(active.data.rules[idx].cache, 23)
    assert.equal((await revise(rules)).status, 409)
    assert.equal(s.count('dispatch'), 0)
    // Simulate an installed bundle changing while the approved policy still
    // contains the previous package digest. A broken policy is not an upgrade.
    const db = new DatabaseSync(join(s.cfg.folder, 'gateway.sqlite'))
    t.after(() => db.close())
    const portal = await portalClient(s)
    const oldRules = structuredClone(active.data.rules)
    const old = random()
    for (const row of oldRules) if (row.adapter === 'oauth') row.digest = old
    const oldText = JSON.stringify(oldRules)
    db.prepare('UPDATE policies SET rules=? WHERE version=?').run(oldText, active.data.version)
    assert.notEqual((await author({ op: 'status' })).status, 200)
    db.prepare('UPDATE policies SET digest=? WHERE version=?').run(sha(oldText), active.data.version)
    assert.notEqual((await portal.rpc('ping')).status, 200)
    const stale = await author({ op: 'status' })
    assert.equal(stale.status, 200)
    assert.equal(stale.data.upgradeRequired, true)
    assert.deepEqual(stale.data.rules, oldRules)
    const replacement = stale.data.rules.map((row) => ({
      ...row,
      digest: stale.data.packages.find((pkg) => pkg.name === row.adapter).digest,
    }))
    const submit = (rules) => author({ op: 'propose', version: stale.data.version, rules })
    assert.notEqual((await submit(oldRules)).status, 200)
    const pending = (await submit(replacement)).data.pending
    assert.equal(pending.version, active.data.version + 1)
    const approval = { op: 'approve', version: pending.version, digest: pending.digest }
    assert.equal((await author(approval)).status, 403)
    assert.notEqual((await portal.rpc('ping')).status, 200)
    const released = await reviewer(approval)
    assert.equal(released.status, 200)
    assert.equal(released.data.upgradeRequired, false)
    assert.equal((await portal.rpc('ping')).status, 200)
    assert.equal(s.count('dispatch'), 0)
    await s.service.close()
    const stopped = await author({ op: 'probe' })
    assert.deepEqual(stopped.data.checks, { login: true, mcp: true, warehouse: false, writeReuse: false })
    assert.equal(stopped.data.version, released.data.version)
  })
