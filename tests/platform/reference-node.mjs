// A one-slot, same-machine rehearsal. No model, cloud service, executable
// workspace content or Harness is launched. Knowledge text stays out of files.
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'

const maxBytes = 4 * 1024 * 1024
const { O_RDONLY, O_NOFOLLOW, O_DIRECTORY, O_NONBLOCK } = constants
const marker = '.mira-request'
const prepared = '.mira-prepared'
const lock = '.mira-slot'
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const hash = (...values) => sha(values.join('\n'))
const validId = (x) => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(x)
const validHash = (x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const positive = (x) => Number.isSafeInteger(x) && x > 0
const terminal = (state) => state === 'done' || state === 'error'
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino
const historyDigest = (before, sessionId, round, question) =>
  hash('history-v1', before, sessionId, String(round), question)

function ensure(condition, code = 'UNVERIFIED_STATE') {
  if (!condition) throw Error(code)
}
function proof({ ticket, mount }, stage, ...extra) {
  return hash('reference-node-v1', ticket.runId, ticket.instanceId, stage, mount.requestHash, ...extra)
}
function cleanup(plan) {
  return Object.fromEntries(
    ['stop', 'detach', 'terminate', 'cleanup'].map((stage) => [stage + 'Proof', proof(plan, stage)]),
  )
}

// These are pre-provisioned private POSIX directories. The slot is disposable,
// the disk is not. Reject aliases and re-check directory ownership on every use.
function directory(path) {
  ensure(isAbsolute(path) && O_NOFOLLOW && O_DIRECTORY)
  const resolved = resolve(path)
  const stat = privateDirectory(resolved)
  return { path: realpathSync(resolved), stat }
}
function privateDirectory(path) {
  const info = lstatSync(path)
  ensure(info.isDirectory() && info.uid === process.getuid() && (info.mode & 0o077) === 0)
  return info
}
function child(root, name) {
  ensure(sameFile(root.stat, privateDirectory(root.path)))
  ensure(/^[a-zA-Z0-9_.-]+$/.test(name) && name !== '.' && name !== '..')
  return join(root.path, name)
}
function syncDirectory(root) {
  const fd = openSync(root.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
  try {
    ensure(sameFile(root.stat, fstatSync(fd)))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
function publish(root, name, bytes) {
  const fd = openSync(child(root, name), 'wx', 0o400)
  try {
    writeFileSync(fd, bytes)
    fsyncSync(fd)
    return fstatSync(fd)
  } finally {
    closeSync(fd)
    syncDirectory(root)
  }
}
function read(root, name) {
  const fd = openSync(child(root, name), O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    ensure(info.isFile() && info.nlink === 1 && info.uid === process.getuid() && (info.mode & 0o377) === 0)
    ensure(info.size > 0 && info.size <= maxBytes)
    const bytes = readFileSync(fd)
    ensure(bytes.length === info.size)
    return bytes
  } finally {
    closeSync(fd)
  }
}
function remove(root, name, expected) {
  const path = child(root, name)
  const info = lstatSync(path)
  ensure(info.isFile() && info.nlink === 1 && sameFile(expected, info))
  unlinkSync(path)
  syncDirectory(root)
}
function dispose(root, work, files) {
  for (const [name, info] of files) remove(work, name, info)
  ensure(!readdirSync(work.path).length && sameFile(work.stat, lstatSync(work.path)))
  rmdirSync(work.path)
  syncDirectory(root)
  ensure(!lstatSync(work.path, { throwIfNoEntry: false }))
}

function validatePlan({ ticket: t, mount: m, binding: b }) {
  ensure(
    [
      t.jobId,
      t.runId,
      t.instanceId,
      t.leaseId,
      t.instanceLeaseId,
      m.workspaceId,
      m.mountId,
      m.candidateId,
      b.agentId,
      b.environmentId,
      b.suiteId,
    ].every(validId),
  )
  ensure(
    [t.attempt, t.jobEpoch, t.instanceEpoch, m.writerEpoch, b.agentVersion, b.environmentVersion].every(
      positive,
    ),
  )
  ensure(validHash(m.requestHash) && validHash(b.suiteHash) && validHash(b.imageDigest))
  ensure(
    ['aliyun', 'opensandbox'].includes(b.sandbox) &&
      ['dsh', 'codex'].includes(b.harness) &&
      ['copy', 'volume'].includes(b.storageMode),
  )
  ensure(typeof b.suiteVersion === 'string' && b.suiteVersion.length > 0)
  if (m.baseVersion === 0) ensure(m.copyId === '' && m.baseDigest === '' && m.historyHash === '')
  else
    ensure(
      positive(m.baseVersion) &&
        validId(m.copyId) &&
        m.copyId !== m.candidateId &&
        validHash(m.baseDigest) &&
        validHash(m.historyHash),
    )
}

function address(plan, copyId) {
  const { binding: b, mount } = plan
  return Buffer.from(
    JSON.stringify([
      'reference-history-v1',
      mount.workspaceId,
      copyId,
      b.agentId,
      b.agentVersion,
      b.environmentId,
      b.environmentVersion,
      b.suiteId,
      b.suiteVersion,
      b.suiteHash,
      b.imageDigest,
      b.sandbox,
      b.harness,
      b.storageMode,
    ]),
  )
}
function seal(key, plan, session) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 })
  cipher.setAAD(address(plan, plan.mount.candidateId))
  const body = Buffer.concat([cipher.update(JSON.stringify(session), 'utf8'), cipher.final()])
  const bytes = Buffer.concat([nonce, cipher.getAuthTag(), body])
  ensure(bytes.length <= maxBytes)
  return bytes
}
function restore(key, plan, copyId, bytes, expectedHistory) {
  ensure(bytes.length > 28 && bytes.length <= maxBytes)
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), { authTagLength: 16 })
  cipher.setAAD(address(plan, copyId))
  cipher.setAuthTag(bytes.subarray(12, 28))
  const body = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()])
  const session = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
  ensure(
    validId(session.sessionId) &&
      Array.isArray(session.questions) &&
      session.questions.length > 0 &&
      session.questions.length <= 100,
  )
  let previous = '',
    last = 0
  for (const item of session.questions) {
    validateQuestion(item, last)
    previous = historyDigest(previous, session.sessionId, item.round, item.question)
    ensure(item.historyHash === previous)
    last = item.round
  }
  if (expectedHistory !== undefined) ensure(previous === expectedHistory)
  return session
}
function validateQuestion({ round, question }, last) {
  ensure(positive(round) && round > last && round <= 100)
  ensure(
    typeof question === 'string' &&
      question.trim() &&
      question.length <= 10000 &&
      [...question].length <= 5000 &&
      !/[\0\ud800-\udfff]/u.test(question),
  )
}
function append(previous, mount, { sessionId, round, question, historyHash }) {
  ensure(validId(sessionId) && (!previous || previous.sessionId === sessionId))
  const history = previous?.questions ?? []
  validateQuestion({ round, question }, history.at(-1)?.round ?? 0)
  ensure(historyHash === historyDigest(mount.historyHash, sessionId, round, question))
  return { sessionId, questions: [...history, { round, question, historyHash }] }
}

export class ReferenceNode {
  #base
  #token
  #key
  #slot
  #disk
  #request
  constructor({ base, token, slotDir, diskDir, storageKey }, request = fetch) {
    ensure(/^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(base) && new URL(base).port !== '0')
    ensure(
      typeof token === 'string' && /^[!-~]+$/.test(token) && validHash(storageKey) && storageKey !== token,
    )
    this.#base = new URL(base).origin + '/api/v1/runtime/'
    this.#token = token
    this.#key = Buffer.from(storageKey, 'hex')
    this.#slot = directory(slotDir)
    this.#disk = directory(diskDir)
    const a = this.#slot.path + sep,
      b = this.#disk.path + sep
    ensure(!a.startsWith(b) && !b.startsWith(a) && !sameFile(this.#slot.stat, this.#disk.stat))
    this.#request = request
  }

  async #post(op, body) {
    let response, data
    try {
      response = await this.#request(this.#base + op, {
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.#token },
        body: JSON.stringify(body),
      })
      data = await response.json()
    } catch {
      throw Error('RECEIPT_MISSING')
    }
    ensure(response.ok, 'NODE_REQUEST_REFUSED')
    ensure(data && typeof data === 'object' && !Array.isArray(data), 'RECEIPT_MISSING')
    return data
  }

  async #step(op, input) {
    try {
      return await this.#post(op, input)
    } catch (error) {
      if (error.message !== 'RECEIPT_MISSING') throw error
      if (op === 'claim') return this.#post(op, input)
      // Consult the original ticket. Never replay a context lookup, generation
      // or an external retrieval to guess what the last call did.
      const status = await this.#post('status', { ticket: input.ticket })
      if (op === 'mount' && status.state === 'running') return status
      if (op === 'freeze' && status.state === 'finalizing') return status
      if (op === 'save' && status.state === 'finalizing' && positive(status.checkpointVersion)) return status
      if (op === 'release' || op === 'abort') {
        if (terminal(status.state)) return status
        if (status.state !== 'unknown') return this.#post(op, input)
      }
      ensure(status.state !== 'unknown', 'RECEIPT_MISSING')
      throw Error('NO_CONFIRMED_PROGRESS')
    }
  }

  async once() {
    const slot = this.#slot
    let locked
    try {
      locked = publish(slot, lock, randomUUID())
    } catch {
      throw Error('SLOT_UNAVAILABLE')
    }
    try {
      const files = readdirSync(slot.path)
      ensure(
        files.every((name) => [lock, marker, prepared].includes(name)),
        'SLOT_UNAVAILABLE',
      )
      const existing = files.includes(marker)
      ensure(existing || !files.includes(prepared))
      const requestId = existing ? read(slot, marker).toString('utf8') : randomUUID()
      ensure(validId(requestId))
      const command = existing ? lstatSync(child(slot, marker)) : publish(slot, marker, requestId)
      const plan = await this.#step('claim', { requestId })
      let receipt = null
      if (plan.state !== 'idle') {
        validatePlan(plan)
        ensure(plan.state !== 'leasing' || !files.includes(prepared))
        receipt = await this.#execute(plan, existing)
        ensure(terminal(receipt.state), 'RECEIPT_MISSING')
      } else ensure(!files.includes(prepared))
      const saved = lstatSync(child(slot, prepared), { throwIfNoEntry: false })
      if (saved) remove(slot, prepared, saved)
      remove(slot, marker, command)
      return receipt
    } finally {
      remove(slot, lock, locked)
    }
  }

  async #execute(plan, existing) {
    const { ticket, mount } = plan
    const identity = { jobId: ticket.jobId, runId: ticket.runId }
    const release = { ticket, ...cleanup(plan) }
    const snapshot = mount.candidateId + '.snapshot'
    const sealRecord = (digest) => hash('prepared-v1', ticket.runId, mount.candidateId, digest)
    const readyToRelease = () => {
      try {
        const bytes = read(this.#disk, snapshot)
        ensure(read(this.#slot, prepared).toString('utf8') === sealRecord(sha(bytes)))
        const history = restore(this.#key, plan, mount.candidateId, bytes).questions
        return (history.at(-2)?.historyHash ?? '') === mount.historyHash
      } catch {
        return false
      }
    }
    if (plan.state !== 'leasing') {
      ensure(existing, 'RECEIPT_MISSING')
      const status = await this.#post('status', { ticket })
      ensure(status.state !== 'unknown', 'RECEIPT_MISSING')
      if (terminal(status.state)) return { ...identity, ...status }
      const saved = status.checkpointVersion === mount.baseVersion + 1 && readyToRelease()
      const result = await this.#step(saved ? 'release' : 'abort', release)
      return { ...identity, state: result.state, checkpointVersion: status.checkpointVersion }
    }

    const resourceId = randomUUID()
    const dir = child(this.#slot, resourceId)
    mkdirSync(dir, { mode: 0o700 })
    const work = directory(dir)
    const files = new Map()
    function stage(name, bytes) {
      files.set(name, publish(work, name, bytes))
      return read(work, name)
    }
    let saved = false,
      unknown = false,
      restoredRounds = 0,
      checkpointVersion = 0
    try {
      let previous
      if (mount.baseVersion !== 0) {
        const bytes = stage('base', read(this.#disk, mount.copyId + '.snapshot'))
        ensure(sha(bytes) === mount.baseDigest)
        previous = restore(this.#key, plan, mount.copyId, bytes, mount.historyHash)
        restoredRounds = previous.questions.length
      }
      const activated = await this.#step('mount', {
        ticket,
        mount,
        resourceId,
        mountProof: proof(plan, 'mount', mount.baseDigest, mount.historyHash),
      })
      ensure(activated.state === 'running')
      const context = await this.#step('context', { ticket })
      const session = append(previous, mount, context)
      const frozen = await this.#step('freeze', { ticket })
      ensure(frozen.state === 'finalizing')
      const bytes = stage('next', seal(this.#key, plan, session))
      publish(this.#disk, snapshot, bytes)
      const committed = read(this.#disk, snapshot)
      const digest = sha(committed),
        sizeBytes = committed.length,
        historyHash = context.historyHash
      ensure(digest === sha(bytes))
      ensure(
        JSON.stringify(restore(this.#key, plan, mount.candidateId, committed, historyHash)) ===
          JSON.stringify(session),
      )
      publish(this.#slot, prepared, sealRecord(digest))
      const result = await this.#step('save', {
        ticket,
        digest,
        sizeBytes,
        historyHash,
        saveProof: proof(plan, 'save', digest, String(sizeBytes), historyHash),
      })
      ensure(result.state === 'finalizing' && result.checkpointVersion === mount.baseVersion + 1)
      saved = true
      checkpointVersion = result.checkpointVersion
    } catch (error) {
      unknown = error.message === 'RECEIPT_MISSING'
    } finally {
      // An unexpected file or changed directory identity blocks the release.
      // Do not recursively delete a directory supplied by another writer.
      dispose(this.#slot, work, files)
    }
    ensure(!unknown, 'RECEIPT_MISSING')
    const result = await this.#step(saved && readyToRelease() ? 'release' : 'abort', release)
    return { ...identity, state: result.state, resourceId, restoredRounds, checkpointVersion }
  }
}

if (import.meta.main) {
  try {
    const env = process.env
    const node = new ReferenceNode({
      base: env.MIRA_REFERENCE_BASE,
      token: env.MIRA_REFERENCE_TOKEN,
      slotDir: env.MIRA_REFERENCE_SLOT,
      diskDir: env.MIRA_REFERENCE_DISK,
      storageKey: env.MIRA_REFERENCE_STORAGE_KEY,
    })
    console.log(JSON.stringify((await node.once()) ?? { state: 'idle' }))
  } catch {
    console.error('参考节点未完成。请核对本机工作槽、原操作回执和持久副本。')
    process.exitCode = 1
  }
}
