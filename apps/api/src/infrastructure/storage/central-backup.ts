import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { mkdir, open, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { check, AppError } from '@mira/runner/guards'
import { PostgresControl } from './postgres.ts'
import { tables, recoveryTables } from './tables.ts'
import { closeStorage } from './storage.ts'
import { pauseRestored, verifiedSnapshot } from './backup.ts'
import { checkRecoveryGuard, registerGuard, latestErasure, inventory } from '../../modules/recovery/public.ts'
import type { Asset } from '../../modules/files/public.ts'
import { Envelope, fileHash } from '../objects/objects.ts'
import type { Store } from './store.ts'
import { defaultPlan } from '@mira/domain/recovery'

const durable = tables.filter((t) => !['sessions', 'invites', 'skillReceipts'].includes(t))
const makeKey = (header: string) =>
  new Envelope(Buffer.from(process.env.MIRA_MASTER_KEY || '', 'base64'), header)
const source = (db: DatabaseSync, table: string) =>
  db.prepare('SELECT rowid AS __mira_ordinal,* FROM ' + table + ' ORDER BY rowid').iterate()

// The offline CLI owns the installation lock. An online backup must reuse the
// existing owner instead of trying to acquire a second PostgreSQL lock.
export async function archiveCentral(folder: string) {
  const store = await PostgresControl.open()
  try {
    return await archiveProjection(store, folder)
  } finally {
    await closeStorage(store)
  }
}
export async function archiveProjection(
  store: Store,
  folder: string,
  expires = Date.now() + defaultPlan('central').keepDays * 86400000,
) {
  check(
    store.db.prepare('SELECT 1 FROM accounts LIMIT 1').get(),
    '未找到账号，请确认备份源的 MIRA_STORAGE_ID',
  )
  check(
    recoveryTables.every((t) => (durable as readonly string[]).includes(t)),
    '中心存储尚未接入恢复记录',
  )
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const nonce = randomBytes(16).toString('hex')
  const file = resolve(folder, 'mira-central-' + nonce + '.mira')
  const header = 'mira-archive/3/' + nonce + '/' + expires
  const key = makeKey(header)
  store.registry.verifySecrets()
  registerGuard(store.db, folder, true)
  await store.control?.flush()
  // Freeze every row synchronously at a single point in the projection. Flush
  // through that point before making the archive visible. Do not keep a read
  // transaction on the live connection across an await or spill plaintext to disk.
  const at = Date.now()
  const original = inventory(store.db),
    epoch = latestErasure(store.db)
  const chunks: Buffer[] = []
  const originals: Asset[] = []
  for (const table of durable)
    for (const row of source(store.db, table)) {
      if (table === 'fileAssets') {
        // Staging tickets and reproducible exports must not survive a restore.
        if (!row.target || row.kind === 'export') continue
        originals.push(row as unknown as Asset)
      }
      chunks.push(key.seal(String(chunks.length), JSON.stringify({ table, row })))
    }
  const release = originals.length ? store.control?.pinSnapshot() : undefined
  try {
    await store.control?.flush()
    const output = await open(file, 'wx', 0o600)
    let done = false
    try {
      await output.writeFile(header + '\n')
      for (const bytes of chunks) await output.writeFile(bytes.toString('base64') + '\n')
      for (const original of originals) {
        check(store.control)
        const body = await store.control.download(original)
        const encrypted = key.seal('original/' + original.id, body.toString('base64'))
        await output.writeFile('file:' + original.id + ':' + encrypted.toString('base64') + '\n')
      }
      await output.writeFile('end/' + key.fingerprint('end/' + chunks.length) + '\n')
      await output.sync()
      done = true
    } finally {
      await output.close()
      if (!done) await unlink(file)
    }
    return { file, count: chunks.length, at, original, epoch }
  } finally {
    release?.()
  }
}

function insertRows(store: Store) {
  const columns = durable.map((table) => {
    const names = store.db
      .prepare('PRAGMA table_info(' + table + ')')
      .all()
      .map((r) => String(r.name))
    return {
      table,
      names,
      stmt: store.db.prepare(
        'INSERT INTO ' +
          table +
          '(rowid,' +
          names.join(',') +
          ') VALUES (?,' +
          names.map(() => '?').join(',') +
          ')',
      ),
    }
  })
  return (table: string, row: Record<string, number | string | null>) => {
    const spec = columns.find((s) => s.table === table)
    check(
      spec &&
        typeof row.__mira_ordinal === 'number' &&
        Number.isSafeInteger(row.__mira_ordinal) &&
        row.__mira_ordinal > 0 &&
        Object.keys(row).length === spec.names.length + 1 &&
        spec.names.every((name) => Object.hasOwn(row, name)),
      '快照结构不一致',
    )
    spec.stmt.run(row.__mira_ordinal, ...spec.names.map((name) => row[name]))
  }
}

async function readArchive(input: string, put: ReturnType<typeof insertRows>, store: Store) {
  const originals = new Map<string, Asset>()
  let version = 0
  let transferring = false
  let readingFiles = false
  let legacyScanOrdinal = 0
  const validExpiry = () =>
    check(Number.isSafeInteger(expires) && expires > Date.now(), '快照已到期，禁止恢复')
  const file = await open(input, 'r')
  let count = 0,
    key: Envelope | undefined,
    finished = false,
    expires = 0
  try {
    for await (const line of file.readLines({ autoClose: false })) {
      check(!finished)
      if (!key) {
        const header = line.match(/^mira-archive\/([23])\/[0-9a-f]{32}\/(\d+)$/)
        check(header)
        version = Number(header[1])
        expires = Number(header[2])
        key = makeKey(line)
      } else if (line.startsWith('file:')) {
        if (!readingFiles) {
          // Archive writers put all SQL rows before the first file. Check
          // the independent erasure ledger before any PUT into the new bucket.
          readingFiles = true
          if (store.control) {
            transferring = true
            validExpiry()
            checkRecoveryGuard(store.db, dirname(input), undefined, true)
            transferring = false
          }
        }
        const id = line.slice(5, 21)
        const original = originals.get(id)
        check(version === 3 && original && line[21] === ':')
        const data = Buffer.from(key.open('original/' + id, Buffer.from(line.slice(22), 'base64')), 'base64')
        check(data.length === original.size && fileHash(data) === original.hash)
        // An isolated drill verifies every byte without touching a live bucket.
        if (store.control) {
          transferring = true
          check(store.control.info().objects, '快照包含原件，请启用对象存储')
          const hash = await store.control.upload(
            original.team,
            id,
            (async function* () {
              yield data
            })(),
            data.length,
            AbortSignal.timeout(90000),
          )
          check(hash === original.hash)
          transferring = false
        }
        originals.delete(id)
      } else if (/^end\/[a-f0-9]{64}$/.test(line)) {
        check(line === 'end/' + key.fingerprint('end/' + count))
        finished = true
      } else {
        check(!readingFiles)
        const data = JSON.parse(key.open(String(count++), Buffer.from(line, 'base64')))
        if (version === 2) {
          // v2 selected "rowid AS position,*". The incidentScans cursor
          // shadowed that alias. Restore its value and assign rowids in
          // archive order. Teams, not rowids, identify these scan records.
          const { row } = data
          check(!Object.hasOwn(row, '__mira_ordinal'))
          if (data.table === 'incidentScans') row.__mira_ordinal = ++legacyScanOrdinal
          else {
            row.__mira_ordinal = row.position
            delete row.position
          }
        }
        if (data.table === 'fileAssets') {
          check(version === 3 && data.row.target && !data.row.expires && data.row.kind !== 'export')
          originals.set(data.row.id, data.row)
        }
        put(data.table, data.row)
      }
    }
    check(finished && count > 0 && originals.size === 0)
  } catch (error) {
    if (transferring)
      throw error instanceof AppError ? error : new AppError('恢复原件失败，请检查对象存储', 503)
    throw new AppError('中心快照无法解密或内容不完整，请核对原密钥与文件版本')
  } finally {
    await file.close()
  }
  validExpiry()
  return count
}
async function readLocal(input: string, put: ReturnType<typeof insertRows>) {
  const sourceFile = await verifiedSnapshot(input)
  const db = new DatabaseSync(sourceFile, { readOnly: true })
  let count = 0
  try {
    for (const table of durable) {
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)) continue
      for (const row of source(db, table)) {
        put(table, row as Record<string, number | string | null>)
        count++
      }
    }
    return count
  } finally {
    db.close()
  }
}

// Both the drill and the real empty-installation restore use this transaction.
// An isolated projection never connects to PostgreSQL, Redis or object storage.
export async function restoreProjection(store: Store, input: string, local = false, live?: DatabaseSync) {
  check(!store.db.prepare('SELECT 1 FROM accounts LIMIT 1').get(), '恢复目标已有数据', 409)
  store.db.exec('BEGIN IMMEDIATE')
  try {
    const put = insertRows(store)
    const count = await (local ? readLocal(input, put) : readArchive(input, put, store))
    check(store.db.prepare('SELECT 1 FROM accounts LIMIT 1').get(), '快照不存在可恢复的账号')
    checkRecoveryGuard(store.db, dirname(input), live, !local)
    store.registry.verifySecrets()
    // The same reset clears noticeRoutes for both an encrypted restore and
    // a SQLite import. Keep noticeDeliveries as receipts, never queue items.
    pauseRestored(store.db)
    store.recoverInterruptedRuns()
    store.knowledge.rebuild()
    store.db.exec('COMMIT')
    return { count }
  } catch (e) {
    store.db.exec('ROLLBACK')
    throw e
  }
}

export async function restoreCentral(input: string, local = false) {
  const store = await PostgresControl.open()
  try {
    await store.control!.checkEmpty()
    const result = await restoreProjection(store, input, local)
    await store.control!.flush()
    return result
  } finally {
    await closeStorage(store)
  }
}
