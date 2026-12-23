import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { check, digest, inspect, OfflineError } from './inspection.mjs'

const limit = 128 * 1024 * 1024
const magic = Buffer.from('MIRA-OFFLINE-V1\n')
const stat = (path) => lstatSync(path, { throwIfNoEntry: false, bigint: true })
const same = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino
function offline(file) {
  for (const suffix of ['.writer', '-wal', '-shm', '-journal'])
    check(!stat(file + suffix), 'OFFLINE_SNAPSHOT_REQUIRED')
}

// Never give SQLite a path to the original installation, including a WAL-mode source.
// Also reject a changed file on either side of the descriptor read.
function readStable(file, archive) {
  if (!archive) offline(file)
  const prior = stat(file)
  check(prior?.isFile() && prior.nlink === 1n && prior.size > 0n, 'INVALID_SOURCE')
  check(prior.size <= BigInt(limit + (archive ? 4096 : 0)), 'SOURCE_TOO_LARGE')
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = fstatSync(fd, { bigint: true })
    check(
      same(prior, before) && before.size === prior.size && before.ctimeNs === prior.ctimeNs,
      'SOURCE_CHANGED',
    )
    const data = Buffer.alloc(Number(before.size))
    for (let offset = 0; offset < data.length;) {
      const n = readSync(fd, data, offset, data.length - offset, null)
      check(n > 0, 'SOURCE_CHANGED')
      offset += n
    }
    const after = stat(file)
    check(
      same(before, after) &&
        before.ctimeNs === after.ctimeNs &&
        before.mtimeNs === after.mtimeNs &&
        before.size === after.size,
      'SOURCE_CHANGED',
    )
    if (!archive) offline(file)
    return data
  } finally {
    closeSync(fd)
  }
}

function inIsolation(bytes, work) {
  check(bytes.length <= limit && bytes.subarray(0, 16).toString() === 'SQLite format 3\0', 'INVALID_DATABASE')
  const scratch = mkdtempSync(join(tmpdir(), 'mira-inspection-'))
  const owned = stat(scratch)
  try {
    const file = join(scratch, 'control.db')
    // The private copy is never an eligible installation, even while being verified.
    mkdirSync(file + '.writer', { mode: 0o700 })
    writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' })
    return work(file)
  } finally {
    if (same(owned, stat(scratch))) rmSync(scratch, { recursive: true, force: true })
  }
}

function withStore(path, readOnly, work) {
  const db = new DatabaseSync(path, { readOnly })
  try {
    return work(db)
  } finally {
    db.close()
  }
}

function offlineKey() {
  const token = process.env.MIRA_OFFLINE_KEY
  check(typeof token === 'string' && /^[0-9a-f]{64}$/.test(token), 'OFFLINE_KEY_REQUIRED')
  return Buffer.from(token, 'hex')
}

function metadata(facts) {
  const { sourceDigest, backend, installation, writerEpoch, migration } = facts
  return { sourceDigest, backend, installation, writerEpoch, migration }
}
function seal(bytes, facts) {
  const key = offlineKey(),
    iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(magic)
  const header = JSON.stringify(metadata(facts)) + '\n'
  return Buffer.concat([
    magic,
    iv,
    cipher.update(header, 'utf8'),
    cipher.update(bytes),
    cipher.final(),
    cipher.getAuthTag(),
  ])
}

function unseal(archive) {
  const key = offlineKey(),
    n = magic.length
  check(archive.length > n + 28 && archive.subarray(0, n).equals(magic), 'INVALID_ARCHIVE')
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, archive.subarray(n, n + 12))
    decipher.setAAD(magic)
    decipher.setAuthTag(archive.subarray(-16))
    const data = Buffer.concat([decipher.update(archive.subarray(n + 12, -16)), decipher.final()])
    const end = data.indexOf(10)
    check(end > 0 && end < 2048, 'INVALID_ARCHIVE')
    return { header: data.subarray(0, end).toString('utf8'), bytes: data.subarray(end + 1) }
  } catch {
    throw new OfflineError('INVALID_ARCHIVE')
  }
}

function publish(target, files) {
  check(!stat(target), 'TARGET_EXISTS')
  mkdirSync(target, { mode: 0o700 })
  const owned = stat(target)
  const created = []
  try {
    for (const [name, bytes] of Object.entries(files)) {
      const file = join(target, name)
      const fd = openSync(file, 'wx', 0o400)
      try {
        created.push([file, fstatSync(fd, { bigint: true })])
        writeFileSync(fd, bytes, { flush: true })
      } finally {
        closeSync(fd)
      }
    }
  } catch (error) {
    if (same(owned, stat(target))) {
      for (const [file, identity] of created) if (same(identity, stat(file))) unlinkSync(file)
      rmdirSync(target)
    }
    throw error
  }
}

function preview(file, bytes, header, target) {
  const prior = withStore(file, true, (db) => inspect(db, bytes))
  check(
    prior.format === 'v1' &&
      prior.installationState === 'serving' &&
      header === JSON.stringify(metadata(prior)),
    'ARCHIVE_MISMATCH',
  )
  withStore(file, false, (db) => {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE')
    check(
      db
        .prepare("UPDATE m_installation SET state='frozen',rev=rev+1,changed_ms=? WHERE state='serving'")
        .run(Date.now()).changes === 1,
      'FREEZE_FAILED',
    )
    db.exec('COMMIT')
  })
  const frozen = readFileSync(file)
  const report = withStore(file, true, (db) => inspect(db, frozen))
  check(
    report.installationState === 'frozen' &&
      report.installation === prior.installation &&
      report.backend === prior.backend &&
      report.writerEpoch === prior.writerEpoch,
    'FREEZE_FAILED',
  )
  const output = { action: 'preview', ...report, originalDigest: prior.sourceDigest }
  publish(target, { 'control.db': frozen, 'report.json': JSON.stringify(output, null, 2) + '\n' })
  return output
}

function run(args) {
  const [action, source, target] = args
  check(
    ((action === 'inspect' && args.length === 2) ||
      (['backup', 'preview'].includes(action) && args.length === 3 && target)) &&
      source,
    'USAGE',
  )
  const file = resolve(source)
  const data = readStable(file, action === 'preview')
  if (action === 'preview') {
    const { header, bytes } = unseal(data)
    return inIsolation(bytes, (copy) => preview(copy, bytes, header, resolve(target)))
  }
  return inIsolation(data, (copy) =>
    withStore(copy, true, (db) => {
      const facts = inspect(db, data)
      if (action === 'inspect') return { action, ...facts }
      check(facts.format === 'v1' && facts.installationState === 'serving', 'BACKUP_REQUIRES_V1_INSTALLATION')
      const localHash = db.prepare('SELECT verifier_ref FROM m_installation').get().verifier_ref.split(':')[2]
      check(digest(offlineKey().toString('hex')) !== localHash, 'SEPARATE_KEY_REQUIRED')
      const archive = seal(data, facts)
      const verified = unseal(archive)
      check(
        verified.bytes.equals(data) && verified.header === JSON.stringify(metadata(facts)),
        'ARCHIVE_MISMATCH',
      )
      offline(file)
      const output = { action, ...facts, archiveDigest: digest(archive) }
      publish(resolve(target), {
        'backup.mira': archive,
        'report.json': JSON.stringify(output, null, 2) + '\n',
      })
      return output
    }),
  )
}

process.umask(0o077)
try {
  process.stdout.write(JSON.stringify(run(process.argv.slice(2))) + '\n')
} catch (error) {
  const code = error instanceof OfflineError ? error.message : 'OFFLINE_CHECK_FAILED'
  process.stderr.write(JSON.stringify({ code, canActivate: false }) + '\n')
  process.exitCode = 1
}
