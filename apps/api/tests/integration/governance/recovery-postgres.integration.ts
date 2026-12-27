import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from 'pg'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { PostgresControl } from '../../../src/infrastructure/storage/postgres.ts'
import { closeStorage, openCentral } from '../../../src/infrastructure/storage/storage.ts'
import { archiveCentral, restoreCentral } from '../../../src/infrastructure/storage/central-backup.ts'
import { recoveryTick } from '../../../src/modules/recovery/recovery.ts'
import { recoveryApi } from '../../../src/modules/recovery-drills/public.ts'
import { appendErasure } from '../../../src/modules/recovery-guard/public.ts'
import { defaultPlan, type RecoveryBoard } from '@mira/domain/recovery'

test('中心存储接入失败时释放本次内存投影，不返回空库', async (t) => {
  const cause = new Error('projection failed')
  const attach = t.mock.method(PostgresControl, 'attach', async () => {
    throw cause
  })
  await assert.rejects(openCentral(), cause)
  assert.equal(attach.mock.callCount(), 1)
  assert.equal(attach.mock.calls[0].arguments[0]?.db.isOpen, false)
})

// Replace only the driver boundary. PostgresControl still performs its own
// projection setup, trigger capture, encryption, flush, reopen and decryption.
// This fixture does not test PostgreSQL SQL syntax, locks or a network server.
function isolatedDriver(t: TestContext) {
  type Row = { installation: string; relation: string; ordinal: number; payload: Buffer; object_key: null }
  const installations = new Map<string, string>()
  let rows = new Map<string, Row>(),
    batch = new Map<string, Row>()
  t.mock.method(Client.prototype, 'connect', async () => {})
  t.mock.method(Client.prototype, 'end', async () => {})
  t.mock.method(Client.prototype, 'query', async (sql: string, args: unknown[] = []) => {
    const installation = String(args[0]),
      relation = String(args[1]),
      ordinal = Number(args[2])
    const key = installation + '/' + relation + '/' + ordinal
    if (sql.startsWith('SELECT pg_try_advisory_lock')) return { rows: [{ acquired: true }] }
    if (sql.trim().startsWith('CREATE TABLE') || sql === 'SELECT 1') return {}
    if (sql.startsWith('INSERT INTO mira_installations')) {
      if (!installations.has(installation)) installations.set(installation, relation)
    } else if (sql.startsWith('SELECT version,verifier'))
      return { rows: [{ version: 1, verifier: installations.get(installation) }] }
    else if (sql.startsWith('SELECT ordinal,payload'))
      return {
        rows: [...rows.values()]
          .filter((r) => r.installation === installation && r.relation === relation && r.ordinal > ordinal)
          .sort((a, b) => a.ordinal - b.ordinal)
          .slice(0, 128),
      }
    else if (sql.startsWith('SELECT 1 FROM mira_records'))
      return { rowCount: Number([...rows.values()].some((row) => row.installation === installation)) }
    else if (sql === 'BEGIN') batch = new Map(rows)
    else if (sql === 'COMMIT') rows = batch
    else if (sql === 'ROLLBACK') batch.clear()
    else if (sql.startsWith('INSERT INTO mira_records')) {
      const payload = args[4]
      assert.ok(Buffer.isBuffer(payload))
      assert.equal(args[5], null)
      batch.set(key, { installation, relation, ordinal, payload, object_key: null })
    } else if (sql.startsWith('DELETE FROM mira_records')) batch.delete(key)
    else throw Error('演练替身未实现该存储调用')
    return {}
  })
  return () => [...rows.values()]
}

test('中心控制器重开后还原计划和删除记录，空目标恢复持久化冻结状态，拒绝已使用的目标', async (t) => {
  const root = mkdtempSync(resolve(tmpdir(), 'recovery-pg-driver-'))
  t.diagnostic('中心驱动替身专属目录 ' + root)
  const env = process.env
  t.after(() => {
    process.env = env
    rmSync(root, { recursive: true })
    assert.equal(existsSync(root), false)
  })
  const rows = isolatedDriver(t)
  process.env = {
    TMPDIR: root,
    MIRA_PG_HOST: 'fixture.example.test',
    MIRA_PG_DATABASE: 'fixture',
    MIRA_PG_USER: 'demo',
    MIRA_PG_PASSWORD: randomBytes(12).toString('hex'),
    MIRA_STORAGE_ID: 'lab-original',
    MIRA_MASTER_KEY: randomBytes(32).toString('base64'),
    MIRA_BACKUP_DIR: resolve(root, 'snapshots'),
    MIRA_RECOVERY_LEDGER_DIR: resolve(root, 'ledger'),
  }
  const store = await openCentral()
  const actor = store.onboard(),
    team = store.profile(actor.user).teams[0].id
  const plan = { ...defaultPlan('central'), enabled: true, intervalMinutes: 30 }
  try {
    await recoveryApi(store, actor.user, { op: 'save', team, plan, revision: 0 })
    store.db
      .prepare('INSERT INTO noticeRoutes VALUES(?,?,?,?,?,?)')
      .run(team, actor.user, 'stamp', 'scope', Date.now() + 10000, 'r')
    store.db
      .prepare('INSERT INTO noticeDeliveries VALUES(?,?,?,?,?,?,?,?,?)')
      .run('id', team, actor.user, 'scope', 'item', Date.now(), 'sending', 1, 'r')
    await recoveryTick(store)
    assert.ok(rows().some((r) => r.relation === 'recoveryCopies'))
    assert.ok(rows().every((r) => !r.payload.includes(actor.user) && !r.payload.includes(actor.token)))
  } finally {
    await closeStorage(store)
  }
  const reopened = await openCentral()
  try {
    const board = (await recoveryApi(reopened, actor.user, { op: 'board', team })) as RecoveryBoard
    assert.deepEqual(board.plan, plan)
    assert.equal(board.copies, 1)
    assert.equal(board.latest.backup?.trigger, 'auto')
    const drill = (await recoveryApi(reopened, actor.user, {
      op: 'drill',
      team,
      confirm: true,
    })) as RecoveryBoard
    assert.equal(drill.latest.drill?.ok, true)
  } finally {
    await closeStorage(reopened)
  }
  const archive = await archiveCentral(resolve(root, 'snapshots'))
  process.env.MIRA_STORAGE_ID = 'lab-recovered'
  await restoreCentral(archive.file)
  await assert.rejects(restoreCentral(archive.file), /已有数据/)
  const target = await openCentral()
  try {
    assert.equal(target.session(actor.token), undefined)
    assert.equal(target.db.prepare('SELECT 1 FROM noticeRoutes').get(), undefined)
    assert.equal(target.db.prepare('SELECT status FROM noticeDeliveries').get()?.status, 'unknown')
    const board = (await recoveryApi(target, actor.user, { op: 'board', team })) as RecoveryBoard
    assert.equal(board.copies, 0)
    assert.equal(board.plan.enabled, false)
  } finally {
    await closeStorage(target)
  }
  process.env.MIRA_STORAGE_ID = 'lab-original'
  const origin = await openCentral()
  try {
    origin.atomic(() => appendErasure(origin.db, team, 'fixture', [actor.user]))
  } finally {
    await closeStorage(origin)
  }
  assert.ok(rows().some((r) => r.relation === 'recoveryErasures' && r.installation === 'lab-original'))
  process.env.MIRA_STORAGE_ID = 'lab-empty'
  await assert.rejects(restoreCentral(archive.file), /删除或撤权/)
  assert.ok(!rows().some((r) => r.installation === 'lab-empty'))
  process.env.MIRA_STORAGE_ID = 'lab-recovered'
  await assert.rejects(openCentral(), /删除或撤权/)
})
