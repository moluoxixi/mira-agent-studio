// Offline DB03 drill. Control data is replayed on a private copy using the installation's checked statements.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const env = process.env
const hash = (...values) =>
  createHash('sha256')
    .update(values.length === 1 ? values[0] : values.join('\n'))
    .digest('hex')
const check = (value, label) => {
  if (!value) throw new Error(label)
}
const encode = (data) => Buffer.from(JSON.stringify(data))
const write = (path, bytes) => writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 })
const root = fileURLToPath(new URL('../../spec/control/', import.meta.url))
const magic = 'MIRA-DB03-BACKUP-1'
const fileLimit = 512 * 1024 * 1024
const stateKey = (s) => env['MIRA_DB03_' + s + '_KEY']
const key = (name) => {
  const raw = stateKey(name)
  check(/^[0-9a-f]{64}$/.test(raw), 'INVALID_KEY')
  return Buffer.from(raw, 'hex')
}
const installation = env.MIRA_DB03_INSTALLATION
const backend = env.MIRA_DB03_BACKEND ?? 'java'
const operator = env.MIRA_DB03_OPERATOR

function stable(file) {
  const stat = lstatSync(file, { bigint: true })
  check(
    stat.isFile() && stat.nlink === 1n && stat.size > 0n && stat.size <= BigInt(fileLimit),
    'INVALID_FILE',
  )
  const fd = openSync(file, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const before = fstatSync(fd, { bigint: true })
    const bytes = readFileSync(fd)
    const after = lstatSync(file, { bigint: true })
    for (const k of ['ino', 'dev', 'ctimeNs', 'mtimeNs', 'size'])
      check(before[k] === stat[k] && stat[k] === after[k], 'SOURCE_CHANGED')
    check(BigInt(bytes.length) === stat.size, 'SOURCE_CHANGED')
    return bytes
  } finally {
    closeSync(fd)
  }
}

function decrypt(secret, scope, data) {
  const bytes = Buffer.from(data)
  const cipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12))
  cipher.setAAD(Buffer.from(scope))
  cipher.setAuthTag(bytes.subarray(-16))
  return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()])
}

function encrypt(secret, scope, data) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secret, iv)
  cipher.setAAD(Buffer.from(scope))
  return Buffer.concat([iv, cipher.update(data), cipher.final(), cipher.getAuthTag()])
}

function bind(record, secret) {
  return createHmac('sha256', secret).update(encode(record)).digest('hex')
}

function loadEvidence(path, secret) {
  const { record, proof } = JSON.parse(stable(path))
  check(timingSafeEqual(Buffer.from(bind(record, secret)), Buffer.from(proof)), 'INVALID_PROOF')
  return record
}

function approvalKey() {
  const approver = key('APPROVAL')
  check(
    ['CONTROL', 'JOURNAL', 'BACKUP'].every((name) => !approver.equals(key(name))),
    'SEPARATE_KEY_REQUIRED',
  )
  return approver
}

// Copy protection must outlive restoration of the control database. All mutations share the witness writer lock.
function archiveEvent(path, copyId, revision, kind, reference) {
  const db = database(path, false)
  const id = randomUUID()
  try {
    db.exec('PRAGMA synchronous=FULL')
    if (kind === 'seal')
      db.exec(`CREATE TABLE IF NOT EXISTS m_witness_archive(
      installation_id TEXT NOT NULL,copy_id TEXT NOT NULL,revision INTEGER NOT NULL,
      event_id TEXT NOT NULL UNIQUE,kind TEXT NOT NULL,reference TEXT NOT NULL,actor TEXT NOT NULL,at_ms INTEGER NOT NULL,
      PRIMARY KEY(installation_id,copy_id,revision)) STRICT`)
    const actor = operator ?? 'offline'
    check(/^[a-zA-Z0-9_-]{1,96}$/.test(actor), 'OPERATOR_REQUIRED')
    db.prepare('INSERT INTO m_witness_archive VALUES(?,?,?,?,?,?,?,?)').run(
      installation,
      copyId,
      revision + 1,
      id,
      kind,
      reference,
      actor,
      Date.now(),
    )
    return id
  } finally {
    db.close()
  }
}

function archiveStatus(witness, copyId, bytes) {
  const rows = witness
    .prepare('SELECT * FROM m_witness_archive WHERE installation_id=? AND copy_id=? ORDER BY revision')
    .all(installation, copyId)
  check(rows[0]?.kind === 'seal' && rows[0].reference === hash(bytes), 'ARCHIVE_UNKNOWN')
  const active = new Map()
  let lastRequest = 0
  for (const [index, row] of rows.entries()) {
    check(row.revision === index + 1, 'ARCHIVE_HISTORY_GAP')
    if (row.kind === 'retire') throw new Error('ARCHIVE_RETIRED')
    if (row.kind === 'hold') active.set(row.event_id, row)
    if (row.kind === 'lift') check(active.delete(row.reference), 'ARCHIVE_HISTORY_GAP')
    if (row.kind === 'request') lastRequest = row.at_ms
  }
  const holds = Array.from(active.values(), (row) => ({ holdId: row.event_id, reason: row.reference }))
  return { active, holds, revision: rows.length, lastRequest }
}

function identity(info) {
  check(
    ['java', 'hono'].includes(backend) &&
      info?.backend === backend &&
      info.format_no === 3 &&
      info.dialect === 'sqlite' &&
      info.installation_id === installation &&
      info.state === 'serving',
    'INSTALLATION_MISMATCH',
  )
  const verified = (local) =>
    hash(
      hash('DB03', info.backend, 'sqlite', installation, String(local), stateKey('CONTROL')),
      'journal',
      hash(stateKey('JOURNAL')),
    )
  check(info.verifier_ref === verified(true) || info.verifier_ref === verified(false), 'INVALID_VERIFIER')
  return info.verifier_ref === verified(true)
}

function protocol(info, db) {
  const plan = JSON.parse(stable(join(root, 'manifest.json')))
  check(plan.version === 'DB03', 'INVALID_MANIFEST')
  const selected = new Set(info.capabilities.split(','))
  check(selected.has('governance') && selected.has('access') && selected.has('budget'), 'MISSING_PARENT')
  const expected = new DatabaseSync(':memory:')
  const statements = new Map()
  const baseline = []
  const schema = (store) =>
    store
      .prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name")
      .all()
  try {
    for (const { name: path, sha256 } of plan.files) {
      check(path.startsWith('domains/'), 'INVALID_MANIFEST')
      const name = path.slice('domains/'.length)
      check(/^[a-z][a-z0-9_-]*\/(?:[0-9]{3}|statements)\.sql$/.test(name), 'INVALID_MANIFEST')
      if (!selected.has(name.split('/')[0])) continue
      const sql = stable(join(root, path)).toString('utf8')
      check(hash(sql) === sha256, 'INVALID_MANIFEST')
      if (name.endsWith('statements.sql')) {
        for (const block of sql.split(/^-- name: /gm).filter((s) => s.trim())) {
          const boundary = block.indexOf('\n')
          const id = block.slice(0, boundary).trim()
          check(boundary > 0 && !statements.has(id), 'INVALID_MANIFEST')
          statements.set(id, block.slice(boundary + 1))
        }
      } else {
        expected.exec(sql)
        baseline.push(name + '@' + sha256)
      }
    }
    check(
      baseline.join('\n') === info.baseline &&
        JSON.stringify(schema(expected)) === JSON.stringify(schema(db)),
      'SCHEMA_MISMATCH',
    )
  } finally {
    expected.close()
  }
  return statements
}

function database(path, readOnly) {
  const db = new DatabaseSync(path, { readOnly })
  try {
    db.exec('PRAGMA trusted_schema=OFF;PRAGMA foreign_keys=ON')
    check(
      db.prepare('PRAGMA quick_check').get().quick_check === 'ok' &&
        !db.prepare('PRAGMA foreign_key_check').get(),
      'DATABASE_INVALID',
    )
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function apply(db, witness, info, plan) {
  const tip = witness.prepare('SELECT * FROM m_witness_cut WHERE installation_id=?').get(installation)
  const position = info.recovery_point
  const entry = witness.prepare('SELECT * FROM m_witness_entry WHERE installation_id=? AND position=?')
  const head = db
    .prepare(
      'SELECT position,chain_hash FROM m_recovery_action WHERE installation_id=? ORDER BY position DESC LIMIT 1',
    )
    .get(installation)
  check(
    tip &&
      tip.position >= position &&
      head?.position === position &&
      head.chain_hash === entry.get(installation, position)?.chain_hash &&
      witness.prepare('SELECT COUNT(*) AS n FROM m_witness_entry WHERE installation_id=?').get(installation)
        .n === tip.position,
    'WITNESS_MISMATCH',
  )
  const guards = witness.prepare('SELECT * FROM m_witness_guard WHERE installation_id=?').all(installation)
  const guardKey = identity(info)
    ? Buffer.from(hash('rehearsal', hash('witness', info.verifier_ref)), 'hex')
    : key('GUARD')
  for (const kind of ['preservation', 'backup']) {
    const row = guards.find((item) => item.kind === kind)
    check(row && row.valid_until > Date.now(), 'EVIDENCE_MISSING')
    const bytes = decrypt(guardKey, hash('guard', installation, kind), row.proof)
    const proof = JSON.parse(bytes)
    check(
      row.proof_hash === hash(bytes) &&
        proof.installation === installation &&
        proof.kind === kind &&
        proof.until === row.valid_until,
      'INVALID_PROOF',
    )
  }
  const parameter = (value) => {
    if (value?.bytes !== undefined) return Buffer.from(value.bytes, 'base64')
    if (value?.integer !== undefined) return BigInt(value.integer)
    if (typeof value === 'boolean') return Number(value)
    return value
  }
  let previous = head.chain_hash
  for (let index = position + 1; index <= tip.position; index++) {
    const row = witness
      .prepare('SELECT * FROM m_witness_journal WHERE installation_id=? AND position=?')
      .get(installation, index)
    const next = entry.get(installation, index)?.chain_hash
    check(row?.previous_hash === previous && next, 'MISSING_CHANGE')
    const bytes = decrypt(
      key('JOURNAL'),
      hash('journal', installation, String(index), previous, next),
      row.journal,
    )
    check(hash(bytes) === row.journal_hash, 'INVALID_CHANGE')
    const { steps } = JSON.parse(bytes)
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const step of steps) {
        const sql = plan.get(step.statement)
        check(sql && hash(sql) === step.digest, 'UNAPPROVED_CHANGE')
        const result = db.prepare(sql).run(...step.args.map(parameter))
        check(result.changes === step.written, 'DIVERGED_CHANGE')
      }
      const checkpoint = db
        .prepare('SELECT chain_hash FROM m_recovery_action WHERE installation_id=? AND position=?')
        .get(installation, index)
      check(checkpoint?.chain_hash === next, 'WRONG_CHANGE')
      check(
        db.prepare(plan.get('access.journal')).run(row.journal, row.journal_hash, installation, index)
          .changes === 1,
        'MISSING_CHANGE',
      )
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    previous = next
  }
  check(
    previous === tip.chain_hash &&
      db.prepare('SELECT recovery_point FROM m_installation').get().recovery_point === tip.position &&
      !db.prepare('PRAGMA foreign_key_check').get(),
    'WRONG_CUTOFF',
  )
  return tip
}

function run(argv) {
  const [action, primary, independent, source, target, detail] = argv
  const retiring = action === 'retire-request' || action === 'retire'
  const protection = action === 'hold' || action === 'lift'
  check(
    (retiring || protection
      ? argv.length === 6 && detail
      : argv.length === 5 &&
        ['inspect', 'seal', 'preview', 'request', 'approve', 'restore', 'release'].includes(action)) &&
      /^[a-zA-Z0-9_-]{1,96}$/.test(installation ?? '') &&
      primary &&
      independent &&
      source &&
      target,
    'USAGE',
  )
  const control = resolve(primary),
    witnessPath = resolve(independent),
    archive = resolve(source),
    review = resolve(target)
  check(new Set([control, witnessPath, archive, review]).size === 4, 'INVALID_PATH')
  check(
    new Set(['CONTROL', 'JOURNAL', 'BACKUP'].map((n) => key(n).toString('hex'))).size === 3,
    'SEPARATE_KEY_REQUIRED',
  )
  for (const path of [control, witnessPath]) {
    for (const suffix of ['.writer', '-wal', '-shm', '-journal'])
      check(!existsSync(path + suffix), 'OFFLINE_REQUIRED')
  }
  const lock = control + '.writer'
  mkdirSync(lock, { mode: 0o700 })
  const owned = lstatSync(lock)
  const witnessLock = witnessPath + '.writer'
  let scratch, db, witness, witnessOwner
  try {
    mkdirSync(witnessLock, { mode: 0o700 })
    witnessOwner = lstatSync(witnessLock)
    scratch = mkdtempSync(join(tmpdir(), 'mira-db03-restore-'))
    const checkFile = join(scratch, 'control.sqlite')
    const witnessFile = join(scratch, 'witness.sqlite')
    write(witnessFile, stable(witnessPath))
    witness = database(witnessFile, true)
    const backup = action === 'inspect' || action === 'seal'
    const prefix = magic + '\n' + installation
    const sealed = backup ? undefined : stable(archive)
    const metadata = backup ? undefined : JSON.parse(decrypt(key('BACKUP'), prefix, sealed))
    const catalog = backup ? undefined : archiveStatus(witness, metadata.copyId, sealed)
    const data = backup ? stable(control) : Buffer.from(metadata.copy, 'base64')
    if (!backup)
      check(
        metadata.hash === hash(data) &&
          metadata.installation === installation &&
          (metadata.backend ?? 'java') === backend,
        'WRONG_COPY',
      )
    write(checkFile, data)
    db = database(checkFile, false)
    const info = db.prepare('SELECT * FROM m_installation').get()
    identity(info)
    const plan = protocol(info, db)
    const tip = apply(db, witness, info, plan)
    const epoch = witness
      .prepare('SELECT epoch FROM m_witness_fence WHERE installation_id=?')
      .get(installation)?.epoch
    check(Number.isSafeInteger(epoch) && epoch > 0, 'WITNESS_MISMATCH')
    const summary = {
      backend: info.backend,
      dialect: info.dialect,
      format: 'DB03',
      recoveryPoint: tip.position,
      replayed: tip.position - info.recovery_point,
    }
    if (backup) {
      check(summary.replayed === 0 && info.writer_epoch >= epoch, 'STALE_SOURCE')
      if (action === 'seal') {
        const envelope = {
          installation,
          backend: info.backend,
          copyId: randomUUID(),
          hash: hash(data),
          createdAt: Date.now(),
          copy: '',
        }
        // Include base64 expansion, the nonce and tag. Never seal an archive the reader would reject.
        const archiveBytes = encode(envelope).length + 4 * Math.ceil(data.length / 3) + 12 + 16
        check(archiveBytes <= fileLimit, 'ARCHIVE_TOO_LARGE')
        envelope.copy = data.toString('base64')
        const bytes = encode(envelope)
        const result = encrypt(key('BACKUP'), prefix, bytes)
        check(
          result.length === archiveBytes && decrypt(key('BACKUP'), prefix, result).equals(bytes),
          'BACKUP_MISMATCH',
        )
        write(archive, result)
        archiveEvent(witnessPath, envelope.copyId, 0, 'seal', hash(result))
        return { action, ...summary, copyId: envelope.copyId }
      }
      return { action, ...summary }
    }
    let pending = db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM m_metered_call WHERE state IN('held','sent'))
        + (SELECT COUNT(*) FROM m_job WHERE state NOT IN('succeeded','failed','cancelled','rejected'))
        + (SELECT COUNT(*) FROM m_reminder_dispatch WHERE state IN('prepared','sending','unknown','missing')) AS n`,
      )
      .get().n
    if (info.capabilities.split(',').includes('runtime'))
      pending += db
        .prepare("SELECT COUNT(*) AS n FROM m_execution_run WHERE state NOT IN('released','aborted')")
        .get().n
    if (info.capabilities.split(',').includes('enterprise'))
      pending += db
        .prepare("SELECT COUNT(*) AS n FROM m_outbox WHERE delivery IN('prepared','sending','uncertain')")
        .get().n
    // Paused children release both seats. Remote delegations can exist without a
    // job. Neither can be inferred from the count of live executions.
    const pendingDelegations = info.capabilities.split(',').includes('collaboration')
      ? db
          .prepare(
            `SELECT COUNT(*) AS n FROM m_delegation d
          LEFT JOIN m_delegation_wait w USING(tenant_id,delegation_id)
          WHERE d.kind='remote' AND d.state NOT IN('done','cancelled','failed')
             OR d.kind='internal' AND (d.state NOT IN('done','aborted')
               OR d.state='done' AND w.saved_ms IS NOT NULL AND w.resumed_ms IS NULL)`,
          )
          .get().n
      : 0
    pending += pendingDelegations
    const state = {
      ...summary,
      pending,
      pendingDelegations,
      state: 'frozen',
      copyId: metadata.copyId,
      holds: catalog.holds,
    }
    if (action === 'preview') return { action, ...state }
    check(/^[a-zA-Z0-9_-]{1,96}$/.test(operator ?? ''), 'OPERATOR_REQUIRED')
    const currentPath = join(scratch, 'prior.sqlite')
    const currentBytes = stable(control)
    write(currentPath, currentBytes)
    const current = database(currentPath, true)
    let oldEpoch
    try {
      const active = current.prepare('SELECT * FROM m_installation').get()
      identity(active)
      check(
        active.recovery_point === tip.position &&
          active.writer_epoch >= epoch &&
          info.verifier_ref === active.verifier_ref &&
          info.baseline === active.baseline,
        'LIVE_SOURCE_CHANGED',
      )
      oldEpoch = active.writer_epoch
    } finally {
      current.close()
    }
    const remember = (kind, ref) => archiveEvent(witnessPath, metadata.copyId, catalog.revision, kind, ref)
    if (action === 'hold') {
      check(['legal', 'billing', 'investigation', 'dispute'].includes(detail), 'INVALID_REASON')
      check(!catalog.holds.some((row) => row.reason === detail), 'ALREADY_HELD')
      return { action, copyId: metadata.copyId, holdId: remember(action, detail) }
    }
    if (action === 'lift') {
      approvalKey()
      const hold = catalog.active.get(detail)
      check(hold && operator !== hold.actor, 'REVIEW_REQUIRED')
      remember(action, detail)
      return { action, copyId: metadata.copyId, released: detail }
    }
    let replacement
    if (retiring) {
      check(
        identity(info) && pending === 0 && Date.now() - catalog.lastRequest >= 600000,
        'REVIEW_AND_RECONCILIATION_REQUIRED',
      )
      check(!catalog.holds.length, 'ARCHIVE_HELD')
      const uncertain = db.prepare(plan.get('recovery.uncertain'))
      for (const { tenant_id } of db.prepare('SELECT tenant_id FROM m_tenant').all())
        check(!uncertain.get(tenant_id, Date.now()).pending, 'REVIEW_AND_RECONCILIATION_REQUIRED')
      const bytes = stable(resolve(detail))
      const next = JSON.parse(decrypt(key('BACKUP'), prefix, bytes))
      archiveStatus(witness, next.copyId, bytes)
      check(
        next.copyId !== metadata.copyId &&
          next.installation === installation &&
          next.backend === backend &&
          next.createdAt >= metadata.createdAt &&
          next.hash === hash(currentBytes) &&
          currentBytes.equals(Buffer.from(next.copy, 'base64')),
        'REPLACEMENT_REQUIRED',
      )
      replacement = next.copyId
    }
    const scope = hash(
      encode([
        installation,
        hash(sealed),
        hash(currentBytes),
        tip.chain_hash,
        review,
        retiring ? ['retire', archive, catalog.revision, replacement, resolve(detail)] : ['restore'],
      ]),
    )
    const requestFile = join(review, 'request.json')
    const approvalFile = join(review, 'approval.json')
    if (action === 'request' || action === 'retire-request') {
      check(!existsSync(review), 'TARGET_EXISTS')
      mkdirSync(review, { mode: 0o700 })
      const request = { scope, operator, at: Date.now(), runId: randomUUID() }
      if (action === 'request') remember('request', request.runId)
      write(requestFile, encode({ record: request, proof: bind(request, key('BACKUP')) }))
      return { action, ...state, replacement }
    }
    check(lstatSync(review).isDirectory() && !lstatSync(review).isSymbolicLink(), 'INVALID_TARGET')
    const request = loadEvidence(requestFile, key('BACKUP'))
    check(
      request.scope === scope &&
        request.operator !== operator &&
        request.at <= Date.now() &&
        Date.now() - request.at < 600000,
      'REVIEW_REQUIRED',
    )
    const approver = approvalKey()
    if (action === 'retire') {
      check(env.MIRA_DB03_CONFIRM_REHEARSAL === 'isolated-rehearsal', 'REHEARSAL_ONLY')
      const record = {
        scope,
        operator,
        runId: request.runId,
        at: Date.now(),
        retired: metadata.copyId,
        replacement,
      }
      write(approvalFile, encode({ record, proof: bind(record, approver) }))
      check(stable(archive).equals(sealed), 'ARCHIVE_CHANGED')
      // A crash after the durable tombstone can leave bytes, never a restorable copy.
      remember(action, JSON.stringify({ requestor: request.operator, run: request.runId, replacement }))
      rmSync(archive)
      return { action, retired: metadata.copyId, replacement }
    }
    if (action === 'approve') {
      const approval = { scope, operator, runId: request.runId, at: Date.now() }
      write(approvalFile, encode({ record: approval, proof: bind(approval, approver) }))
      return { action, ...state }
    }
    const approval = loadEvidence(approvalFile, approver)
    check(
      approval.scope === scope && approval.runId === request.runId && approval.operator === operator,
      'INVALID_APPROVAL',
    )
    const now = Date.now()
    const staged = join(review, 'control.sqlite')
    const marker = join(review, 'restored.json')
    if (action === 'release') {
      check(
        identity(info) && env.MIRA_DB03_CONFIRM_REHEARSAL === 'isolated-rehearsal' && pending === 0,
        'REVIEW_AND_RECONCILIATION_REQUIRED',
      )
      const confirmed = loadEvidence(marker, approver)
      check(
        confirmed.scope === scope &&
          confirmed.digest === hash(stable(staged)) &&
          confirmed.runId === request.runId &&
          ['.writer', '-wal', '-shm', '-journal'].every((suffix) => !existsSync(staged + suffix)),
        'STAGED_COPY_CHANGED',
      )
      // The original installation must remain restartable if promotion fails.
      // SQLite coordinates the two file-backed databases with a super-journal.
      const anchor = database(witnessPath, false)
      try {
        anchor.prepare('ATTACH DATABASE ? AS candidate').run(staged)
        anchor.exec('PRAGMA main.synchronous=FULL; PRAGMA candidate.synchronous=FULL')
        for (const schema of ['main', 'candidate'])
          check(
            anchor.prepare('PRAGMA ' + schema + '.journal_mode').get().journal_mode === 'delete',
            'ROLLBACK_JOURNAL_REQUIRED',
          )
        anchor.exec('BEGIN IMMEDIATE')
        const next = anchor.prepare('SELECT * FROM candidate.m_installation').get()
        check(
          next.backend === info.backend &&
            next.verifier_ref === info.verifier_ref &&
            next.installation_id === installation &&
            next.recovery_point === tip.position &&
            next.writer_epoch === oldEpoch + 1 &&
            next.state === 'frozen',
          'WRONG_WRITER',
        )
        check(
          anchor
            .prepare('UPDATE main.m_witness_fence SET epoch=? WHERE installation_id=? AND epoch=?')
            .run(next.writer_epoch, installation, epoch).changes === 1,
          'FENCE_CHANGED',
        )
        check(
          anchor
            .prepare(
              "UPDATE candidate.m_recovery_run SET state='released',finished_ms=? WHERE run_id=? AND state='frozen'",
            )
            .run(now, request.runId).changes === 1,
          'INVALID_RECOVERY',
        )
        check(
          anchor
            .prepare(
              "UPDATE candidate.m_installation SET state='serving' WHERE installation_id=? AND state='frozen'",
            )
            .run(installation).changes === 1,
          'INVALID_RECOVERY',
        )
        anchor.exec('COMMIT')
      } finally {
        try {
          if (anchor.isTransaction) anchor.exec('ROLLBACK')
        } finally {
          anchor.close()
        }
      }
      return { ...state, action, state: 'released' }
    }
    db.exec('BEGIN IMMEDIATE')
    db.prepare("UPDATE m_installation SET state='frozen',writer_epoch=?").run(oldEpoch + 1)
    db.prepare('UPDATE m_login_session SET revoked_ms=? WHERE revoked_ms IS NULL').run(now)
    db.exec('DELETE FROM m_signin_attempt')
    db.prepare('INSERT OR IGNORE INTO m_backup_policy VALUES(?,0,1)').run(installation)
    db.prepare('INSERT OR IGNORE INTO m_backup_copy VALUES(?,?,?,?,?)').run(
      installation,
      metadata.copyId,
      info.recovery_point,
      metadata.hash,
      metadata.createdAt,
    )
    db.prepare("INSERT INTO m_recovery_run VALUES(?,?,?,?,?,?,?,?,?,'frozen')").run(
      installation,
      request.runId,
      metadata.copyId,
      tip.position,
      request.operator,
      operator,
      request.at,
      now,
      pending,
    )
    db.exec('COMMIT')
    check(!db.prepare('PRAGMA foreign_key_check').get(), 'INVALID_COPY')
    db.close()
    db = undefined
    const bytes = stable(checkFile)
    write(staged, bytes)
    const record = { scope, runId: request.runId, digest: hash(bytes) }
    write(marker, encode({ record, proof: bind(record, approver) }))
    return { action, ...state }
  } finally {
    db?.close()
    witness?.close()
    if (scratch) rmSync(scratch, { recursive: true, force: true })
    if (witnessOwner && existsSync(witnessLock)) {
      const actual = lstatSync(witnessLock)
      if (actual.isDirectory() && actual.dev === witnessOwner.dev && actual.ino === witnessOwner.ino)
        rmdirSync(witnessLock)
    }
    const locked = lstatSync(lock)
    if (locked.isDirectory() && locked.dev === owned.dev && locked.ino === owned.ino) rmdirSync(lock)
  }
}

try {
  process.stdout.write(JSON.stringify(run(process.argv.slice(2))) + '\n')
} catch (failure) {
  const code = /^[A-Z_]{3,40}$/.test(failure.message) ? failure.message : 'RECOVERY_REJECTED'
  process.stderr.write(code + '\n')
  process.exitCode = 1
}
