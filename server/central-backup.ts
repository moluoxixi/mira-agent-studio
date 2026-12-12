import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { mkdir, open, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import { check, AppError } from './core.ts'
import { tables, PostgresControl } from './postgres.ts'
import { closeStorage } from './storage.ts'
import { pauseRestored, verifiedSnapshot } from './backup.ts'
import { Envelope } from './objects.ts'
import type { Store } from './store.ts'

const durable = tables.filter((t) => !['sessions', 'invites', 'skillReceipts'].includes(t))
const makeKey = (nonce: string) =>
  new Envelope(Buffer.from(process.env.MIRA_MASTER_KEY || '', 'base64'), 'mira-archive/1/' + nonce)
const source = (db: DatabaseSync, table: string) =>
  db.prepare('SELECT rowid AS position,* FROM ' + table + ' ORDER BY rowid').iterate()

// Acquire the same exclusive installation lock as the server. Each row already
// contains the restored object contents. No object-bucket snapshot or secret file
// is needed. The final authenticated count detects truncation and reordering.
export async function archiveCentral(folder: string) {
  const store = await PostgresControl.open()
  try {
    check(
      store.db.prepare('SELECT 1 FROM accounts LIMIT 1').get(),
      '未找到账号，请确认备份源的 MIRA_STORAGE_ID',
    )
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const nonce = randomBytes(16).toString('hex')
    const file = resolve(folder, 'mira-central-' + nonce + '.mira')
    const key = makeKey(nonce)
    const output = await open(file, 'wx', 0o600)
    let done = false
    let count = 0
    try {
      await output.writeFile('mira-archive/1/' + nonce + '\n')
      for (const table of durable)
        for (const row of source(store.db, table)) {
          const bytes = key.seal(String(count++), JSON.stringify({ table, row }))
          await output.writeFile(bytes.toString('base64') + '\n')
        }
      await output.writeFile('end/' + key.fingerprint('end/' + count) + '\n')
      await output.sync()
      done = true
    } finally {
      await output.close()
      if (!done) await unlink(file)
    }
    return { file, count }
  } finally {
    await closeStorage(store)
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
      spec && Number.isSafeInteger(row.position) && Object.keys(row).length === spec.names.length + 1,
      '快照结构不一致',
    )
    spec.stmt.run(row.position, ...spec.names.map((name) => row[name]))
  }
}

async function readArchive(input: string, put: ReturnType<typeof insertRows>) {
  const file = await open(input, 'r')
  let count = 0,
    key: Envelope | undefined,
    finished = false
  try {
    for await (const line of file.readLines({ autoClose: false })) {
      check(!finished)
      if (!key) {
        const header = line.match(/^mira-archive\/1\/([0-9a-f]{32})$/)
        check(header)
        key = makeKey(header[1])
      } else if (line.startsWith('end/')) {
        check(line === 'end/' + key.fingerprint('end/' + count))
        finished = true
      } else {
        const data = JSON.parse(key.open(String(count++), Buffer.from(line, 'base64')))
        put(data.table, data.row)
      }
    }
    check(finished && count > 0)
    return count
  } catch {
    throw new AppError('中心快照无法解密或内容不完整，请核对原密钥与文件')
  } finally {
    await file.close()
  }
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

export async function restoreCentral(input: string, local = false) {
  const store = await PostgresControl.open()
  try {
    await store.control!.checkEmpty()
    let count = 0
    store.db.exec('BEGIN IMMEDIATE')
    try {
      const put = insertRows(store)
      count = await (local ? readLocal : readArchive)(input, put)
      check(store.db.prepare('SELECT 1 FROM accounts LIMIT 1').get(), '快照不存在可恢复的账号')
      store.registry.verifySecrets()
      pauseRestored(store.db)
      store.recoverInterruptedRuns()
      store.knowledge.rebuild()
      store.db.exec('COMMIT')
    } catch (e) {
      store.db.exec('ROLLBACK')
      throw e
    }
    await store.control!.flush()
    return { count }
  } finally {
    await closeStorage(store)
  }
}
