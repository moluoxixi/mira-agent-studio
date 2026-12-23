import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { backends, fixture, key, root, user } from './fixture.mjs'

const cli = join(root, 'platform/tools/operations.mjs')
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
function operator(dir, offlineKey = key()) {
  return (args, error) => {
    let output
    try {
      output = execFileSync(process.execPath, ['--no-warnings', cli, ...args], {
        encoding: 'utf8',
        stdio: 'pipe',
        timeout: 15000,
        env: { ...process.env, TMPDIR: dir, MIRA_OFFLINE_KEY: offlineKey },
      })
    } catch (e) {
      if (!error) throw e
      assert.equal(e.status, 1)
      assert.deepEqual(JSON.parse(e.stderr), { code: error, canActivate: false })
      return
    }
    assert.equal(error, undefined)
    const response = JSON.parse(output)
    assert.equal(response.canActivate, false)
    assert.ok(response.blockers.includes('INDEPENDENT_CUTOFF_REQUIRED'))
    return response
  }
}
function sql(file, query) {
  const db = new DatabaseSync(file)
  try {
    db.exec(query)
  } finally {
    db.close()
  }
}

test('offline | legacy record counts, unresolved ownership, no actual credentials or writes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-legacy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const run = operator(dir),
    file = join(dir, 'mira.sqlite')
  sql(
    file,
    `PRAGMA journal_mode=WAL;
 CREATE TABLE spaces(id TEXT PRIMARY KEY,body TEXT NOT NULL);
 CREATE TABLE accounts(id TEXT PRIMARY KEY,name TEXT NOT NULL,login TEXT UNIQUE,secret TEXT);
 CREATE TABLE sessions(digest TEXT PRIMARY KEY,user TEXT NOT NULL,expires INTEGER NOT NULL);
 CREATE TABLE memberships(user TEXT,team TEXT,PRIMARY KEY(user,team));
 CREATE TABLE conversations(id TEXT PRIMARY KEY,team TEXT,user TEXT,agent TEXT,scope TEXT,updated INTEGER,body TEXT);
 CREATE TABLE jobs(id TEXT PRIMARY KEY,team TEXT,user TEXT,session TEXT,status TEXT,due INTEGER,updated INTEGER,body TEXT);
 CREATE TABLE runs(id TEXT PRIMARY KEY,at INTEGER,team TEXT,body TEXT);
 CREATE TABLE documents(team TEXT,service TEXT,doc TEXT,v INTEGER,body TEXT,meta TEXT,PRIMARY KEY(team,service,doc,v));
 CREATE TABLE operations(id TEXT PRIMARY KEY,team TEXT,job TEXT,at INTEGER,request TEXT,body TEXT);
 INSERT INTO spaces VALUES('private-team','{}'),('other-team','{}');
 INSERT INTO accounts VALUES('hidden-actor','fake person',NULL,'synthetic-secret');
 INSERT INTO memberships VALUES('hidden-actor','private-team'),('hidden-actor','other-team'),('nobody','foreign');
 INSERT INTO documents(team,service,doc,v) VALUES('private-team','a','doc',1),('private-team','b','doc',1);
 INSERT INTO jobs(id,team,user,status) VALUES('open','other-team','missing','running'),('done','private-team','hidden-actor','done');
 INSERT INTO operations(id,team,request,body) VALUES('a','private-team','same','{"state":"done"}'),
 ('b','private-team','same','{"state":"unknown"}'),('c','private-team','other','incomplete');`,
  )
  const digest = hash(file)
  const facts = run(['inspect', file])
  assert.equal(facts.format, 'legacy')
  assert.equal(facts.sourceDigest, digest)
  assert.deepEqual(facts.ownership, { unclaimedTeams: 2, assignedTenants: 0 })
  for (const name of [
    'teamsWithMultipleSources',
    'duplicateRequests',
    'missingTeamOrAccount',
    'usersInMultipleTeams',
    'jobsWithoutOwner',
  ])
    assert.equal(facts.totals[name], 1, name)
  assert.equal(facts.pending.operations, 2)
  assert.equal(facts.pending.jobs, 1)
  assert.ok(facts.unavailable.includes('leases'))
  assert.doesNotMatch(JSON.stringify(facts), /synthetic-secret|hidden-actor|private-team/)
  run(['backup', file, join(dir, 'backup')], 'BACKUP_REQUIRES_V1_INSTALLATION')
  assert.equal(hash(file), digest)
  assert.deepEqual(readdirSync(dir), ['mira.sqlite'])
})

for (const backend of backends) {
  test(
    backend + ' offline | locked source refused, sealed backup, frozen preview and original isolation',
    async (t) => {
      const f = await fixture(t, backend)
      f.config.actors.push(user('north', 'ADMIN'))
      const run = operator(f.dir),
        db = f.database,
        archiveDir = join(f.dir, 'sealed'),
        archive = join(archiveDir, 'backup.mira')
      const previewDir = join(f.dir, 'preview'),
        preview = join(previewDir, 'control.db')
      await f.start()
      await f.ok('/api/v1/session')
      run(['inspect', db], 'OFFLINE_SNAPSHOT_REQUIRED')
      run(['backup', db, archiveDir], 'OFFLINE_SNAPSHOT_REQUIRED')
      assert.equal(existsSync(archiveDir), false)
      await f.stop()
      f.sql(
        (store) =>
          store.exec(`
    INSERT INTO m_content(tenant_id,team_id,content_id,schema_code,digest,size_bytes,key_ref,object_ref,created_ms,changed_ms)
    VALUES('north','sales','e','test','${'a'.repeat(64)}',20,'test','synthetic-external-object',1,1);
    INSERT INTO m_outbox(tenant_id,team_id,outbox_id,topic,aggregate_key,version_no,destination,body_hash,envelope,due_ms,state,created_ms,changed_ms)
    VALUES('north','sales','o','review','job',1,'test','${'b'.repeat(64)}','e',1,'unknown',1,1);
  `),
        false,
      )
      const before = hash(db)
      const report = run(['inspect', db])
      assert.equal(report.sourceDigest, before)
      assert.equal(report.backend, backend)
      assert.equal(report.installationState, 'serving')
      assert.equal(report.pending.outbox, 1)
      assert.equal(report.totals.tenants, 1)
      assert.ok(report.blockers.includes('UNRESOLVED_WORK'))
      operator(f.dir, '')(['backup', db, archiveDir], 'OFFLINE_KEY_REQUIRED')
      operator(f.dir, f.env.MIRA_TEST_DATA_KEY)(['backup', db, archiveDir], 'SEPARATE_KEY_REQUIRED')
      const backup = run(['backup', db, archiveDir])
      assert.equal(backup.archiveDigest, hash(archive))
      assert.equal(statSync(archive).mode & 0o777, 0o400)
      assert.equal(readFileSync(archive).includes(Buffer.from('synthetic-external-object')), false)
      run(['backup', db, archiveDir], 'TARGET_EXISTS')
      operator(f.dir)(['preview', archive, previewDir], 'INVALID_ARCHIVE')
      const corrupted = readFileSync(archive)
      corrupted[65] ^= 1
      writeFileSync(join(f.dir, 'corrupt.mira'), corrupted)
      run(['preview', join(f.dir, 'corrupt.mira'), previewDir], 'INVALID_ARCHIVE')
      assert.equal(existsSync(previewDir), false)
      const recovered = run(['preview', archive, previewDir])
      assert.equal(recovered.originalDigest, before)
      assert.equal(recovered.sourceDigest, hash(preview))
      assert.equal(recovered.installationState, 'frozen')
      assert.equal(recovered.installation, report.installation)
      assert.equal(recovered.writerEpoch, report.writerEpoch)
      assert.equal(recovered.backend, backend)
      assert.equal(recovered.pending.outbox, 1)
      assert.equal(run(['inspect', preview]).installationState, 'frozen')
      assert.deepEqual(JSON.parse(readFileSync(join(previewDir, 'report.json'))), recovered)
      run(['preview', archive, previewDir], 'TARGET_EXISTS')
      for (const target of backends) await f.refuseStart(target, { MIRA_PLATFORM_DB: preview })
      assert.equal(hash(db), before)
      assert.equal(
        readdirSync(f.dir).some((s) => s.startsWith('mira-inspection-')),
        false,
      )
      await f.start()
      assert.equal((await f.ok('/api/v1/session')).backend, backend)
    },
  )

  test(backend + ' offline | reject wrong installer, journals, symbolic links, unknown DDL', async (t) => {
    const f = await fixture(t, backend)
    f.config.actors.push(user('north', 'ADMIN'))
    const run = operator(f.dir),
      db = f.database
    await f.start()
    await f.stop()
    const alias = join(f.dir, 'link')
    symlinkSync(db, alias)
    run(['inspect', alias], 'INVALID_SOURCE')
    for (const ext of ['-journal', '-wal', '-shm']) {
      writeFileSync(db + ext, 'stub')
      run(['inspect', db], 'OFFLINE_SNAPSHOT_REQUIRED')
      unlinkSync(db + ext)
    }
    f.sql((store) => store.exec("UPDATE m_installation SET verifier_ref='incorrect'"), false)
    run(['inspect', db], 'INSTALLATION_MISMATCH')
    f.sql((store) => store.exec('CREATE TABLE unexpected(id INTEGER)'), false)
    run(['inspect', db], 'SCHEMA_MISMATCH')
  })
}
