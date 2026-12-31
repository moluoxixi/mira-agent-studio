import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { openJournal } from '../access/public.ts'
import { Lease } from './lease.ts'
import { Database, Failure, parseObject } from './public.ts'
import { CoreStore } from './store.generated.ts'

test('T32 · replacing an active writer marker with an identical copy invalidates the lease', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-hono-fence-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const lease = new Lease(join(dir, 'control.sqlite'))
  try {
    renameSync(lease.path, lease.path + '.before')
    copyFileSync(lease.path + '.before', lease.path)
    assert.throws(() => lease.verify(), Failure)
  } finally {
    renameSync(lease.path + '.before', lease.path)
    lease.release()
  }
})

test('T44 · strict body rejects duplicate fields, invalid UTF-8, deep arrays and oversized strings', () => {
  assert.deepEqual(parseObject('{"item":["{}"]}'), { item: ['{}'] })
  for (const body of [
    '{"tenant":"a","\\u0074enant":"b"}',
    '{} {}',
    '[]',
    '{"id":"' + 'a'.repeat(1048577) + '"}',
    '{"a":' + '['.repeat(64) + ']'.repeat(64) + '}',
    Uint8Array.of(123, 255, 125),
  ])
    assert.throws(() => parseObject(body), Failure)
})

test('T44 · independent Hono installation, singleton writer, rollback, reopen and configuration binding', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-hono-core-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = {
    MIRA_PLATFORM_CONFIG: join(dir, 'profile.json'),
    MIRA_PLATFORM_DB: join(dir, 'control.sqlite'),
    MIRA_PLATFORM_ROOT: fileURLToPath(new URL('../../../../../', import.meta.url)),
    DATA: 'a'.repeat(64),
  }
  writeFileSync(
    env.MIRA_PLATFORM_CONFIG,
    JSON.stringify({
      schemaVersion: 'DB03',
      dialect: 'sqlite',
      installationId: 'unit',
      keyEnv: 'DATA',
      capabilities: ['access'],
      rehearsal: true,
      tenants: [{ tenant: 'north' }],
    }),
  )
  for (let epoch = 1; epoch <= 2; epoch++) {
    const db = Database.open(openJournal, env)
    try {
      assert.equal(new CoreStore(db).installation()?.backend, 'hono')
      assert.equal(new CoreStore(db).installation()?.writer_epoch, epoch)
      assert.throws(() => Database.open(openJournal, env))
      const witness = new DatabaseSync(env.MIRA_PLATFORM_DB + '.witness')
      const prepare = t.mock.method(DatabaseSync.prototype, 'prepare')
      try {
        const read = () => db.transaction(() => new CoreStore(db).installation()?.writer_epoch)
        assert.equal(read(), epoch)
        witness.exec('UPDATE m_witness_cut SET position=position+1')
        assert.throws(read, { status: 503, code: 'CAPABILITY_UNAVAILABLE' })
        witness.exec('UPDATE m_witness_cut SET position=position-1')
        assert.equal(read(), epoch)
        assert.equal(prepare.mock.callCount(), 0)
      } finally {
        prepare.mock.restore()
        witness.close()
      }
      const effects: number[] = []
      assert.throws(() => db.afterRollback(() => effects.push(0)), Failure)
      db.transaction(() => db.afterRollback(() => effects.push(1)))
      assert.throws(
        () =>
          db.transaction(() => {
            db.afterRollback(() => effects.push(2))
            db.afterRollback(() => effects.push(3))
            new CoreStore(db).corePut({
              tenantId: 'north',
              contentId: 'probe',
              purpose: 'rollback',
              digest: 'probe',
              payload: Buffer.of(1),
              createdMs: 1,
            })
            throw Failure.forbidden()
          }),
        Failure,
      )
      assert.equal(
        new CoreStore(db).coreGet({ tenantId: 'north', contentId: 'probe', purpose: 'rollback' }),
        null,
      )
      assert.deepEqual(effects, [3, 2])
      db.requireRecovery()
    } finally {
      db.close()
    }
  }
  assert.throws(() => Database.open(openJournal, { ...env, DATA: 'b'.repeat(64) }))
})

test('T44 · an abnormal exit releases the writer without discarding a live lock', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-lease-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = {
    MIRA_PLATFORM_CONFIG: join(dir, 'profile.json'),
    MIRA_PLATFORM_DB: join(dir, 'control.sqlite'),
    MIRA_PLATFORM_ROOT: fileURLToPath(new URL('../../../../../', import.meta.url)),
    DATA: 'a'.repeat(64),
  }
  writeFileSync(
    env.MIRA_PLATFORM_CONFIG,
    JSON.stringify({
      schemaVersion: 'DB03',
      dialect: 'sqlite',
      installationId: 'unit',
      keyEnv: 'DATA',
      capabilities: [],
      tenants: [],
    }),
  )
  const module = new URL('./public.ts', import.meta.url).href
  const program =
    'import { Database } from ' +
    JSON.stringify(module) +
    ';import { openJournal } from ' +
    JSON.stringify(new URL('../access/public.ts', import.meta.url).href) +
    ';const db=Database.open(openJournal, process.env);' +
    "process.send('ready');setInterval(()=>db.transaction(()=>db.checkpoint()),5000)"
  const child = spawn(process.execPath, ['--input-type=module', '-e', program], {
    env,
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const exit = once(child, 'exit')
  try {
    assert.deepEqual(
      await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(30000) }), exit]),
      ['ready', undefined],
    )
    assert.throws(() => Database.open(openJournal, env))
  } finally {
    child.kill('SIGKILL')
    await exit
  }
  const db = Database.open(openJournal, env)
  try {
    assert.equal(new CoreStore(db).installation()?.writer_epoch, 2)
  } finally {
    db.close()
  }
})
