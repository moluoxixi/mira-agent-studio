import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { check } from '@mira/server/guards'

export type NativePosition = {
  engine: 'codex' | 'dsh'
  threadId: string
  offset: number
  format: 'mira-rehearsal-v1'
}
export type Checkpoint = { id: string; version: number; digest: string; bytes: number }
type Entry = { name: string; mode: number; bytes: number; hash: string; content: string }
const roots = ['workspace', 'artifacts', 'harness']
const gap = '工作区版本未通过校验'
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const validId = (id: string) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(id)
const validPosition = (p: NativePosition) =>
  p &&
  (p.engine === 'codex' || p.engine === 'dsh') &&
  p.format === 'mira-rehearsal-v1' &&
  validId(p.threadId) &&
  Number.isSafeInteger(p.offset) &&
  p.offset > 0 &&
  Object.keys(p).length === 4

function privateDir(path: string) {
  const stat = lstatSync(path)
  check(stat.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o077), gap)
}
function read(path: string, max: number) {
  const before = lstatSync(path)
  check(before.isFile() && before.size <= max && before.nlink === 1 && before.uid === process.getuid?.(), gap)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const after = fstatSync(fd)
    check(
      before.dev === after.dev && before.ino === after.ino && after.nlink === 1 && after.size === before.size,
      gap,
    )
    const bytes = readFileSync(fd)
    const end = fstatSync(fd)
    check(bytes.length === after.size && end.nlink === 1 && end.ctimeMs === after.ctimeMs, gap)
    return bytes
  } finally {
    closeSync(fd)
  }
}
function durable(path: string, content?: Buffer, mode = 0o400) {
  const fd = openSync(path, content ? 'wx' : constants.O_DIRECTORY | constants.O_NOFOLLOW, mode)
  try {
    if (content) writeFileSync(fd, content)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
function initialize(root: string) {
  mkdirSync(root, { mode: 0o700 })
  for (const dir of roots) mkdirSync(join(root, dir), { mode: 0o700 })
}
function validateName(name: string) {
  const parts = name.split('/')
  check(
    roots.includes(parts[0]) &&
      parts.length >= 2 &&
      parts.length <= 24 &&
      name.length <= 460 &&
      parts.every((s) => s && !s.startsWith('.') && s.trim() === s && !/[\x00-\x1f\x7f\\:%]/.test(s)),
    gap,
  )
}
function collect(root: string) {
  privateDir(root)
  check(readdirSync(root).length === roots.length, gap)
  const entries: Entry[] = []
  const names = new Set<string>()
  let size = 0
  function walk(dir: string) {
    privateDir(join(root, dir))
    for (const child of readdirSync(join(root, dir)).sort()) {
      const name = dir + '/' + child
      validateName(name)
      const canonical = name.normalize('NFC').toLowerCase()
      check(!names.has(canonical) && names.size < 512, gap)
      names.add(canonical)
      const path = join(root, name)
      const stat = lstatSync(path)
      if (stat.isDirectory()) walk(name)
      else {
        const bytes = read(path, 2 * 1024 * 1024)
        size += bytes.length
        check(size <= 8 * 1024 * 1024 && !(stat.mode & 0o7177), gap)
        entries.push({
          name,
          mode: stat.mode & 0o600,
          bytes: bytes.length,
          hash: sha(bytes),
          content: bytes.toString('base64'),
        })
      }
    }
  }
  for (const dir of roots) walk(dir)
  return entries
}

// Only validated contents of the new guest tree may enter an active storage mount.
export function activeFiles(root: string) {
  return collect(root).map(({ name, bytes, hash, content }) => ({ name, bytes, hash, content }))
}

// The durable store is outside the disposable guest. Only the Java head selects a candidate.
export function checkpoints(vault: string, key: Buffer) {
  check(key.length === 32, gap)
  mkdirSync(vault, { recursive: true, mode: 0o700 })
  privateDir(vault)
  const aad = (scope: string, id: string, version: number) => {
    check(/^[a-f0-9]{64}$/.test(scope) && validId(id) && Number.isSafeInteger(version) && version > 0, gap)
    return Buffer.from(JSON.stringify(['mira-checkpoint-v1', scope, id, version]))
  }
  function open(scope: string, ref: Checkpoint) {
    const binding = aad(scope, ref.id, ref.version)
    privateDir(vault)
    const bytes = read(join(vault, ref.id), 12 * 1024 * 1024)
    check(bytes.length === ref.bytes && sha(bytes) === ref.digest, gap)
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
    decipher.setAAD(binding)
    decipher.setAuthTag(bytes.subarray(12, 28))
    const body = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
    const data: { entries: Entry[]; native: NativePosition; deleted: string[] } = JSON.parse(body)
    check(
      Array.isArray(data.entries) &&
        data.entries.length <= 512 &&
        validPosition(data.native) &&
        Array.isArray(data.deleted),
      gap,
    )
    const names = new Set<string>()
    for (const entry of data.entries) {
      validateName(entry.name)
      const bytes = Buffer.from(entry.content, 'base64')
      check(
        (entry.mode === 0o400 || entry.mode === 0o600) &&
          bytes.length === entry.bytes &&
          sha(bytes) === entry.hash &&
          !names.has(entry.name),
        gap,
      )
      names.add(entry.name)
    }
    for (const name of data.deleted) {
      validateName(name)
      check(!names.has(name), gap)
    }
    return { ...data, body }
  }
  function save(root: string, scope: string, id: string, native: NativePosition, parent?: Checkpoint) {
    const version = (parent?.version ?? 0) + 1
    const binding = aad(scope, id, version)
    const prior = parent && open(scope, parent)
    check(
      validPosition(native) &&
        native.offset === (prior?.native.offset ?? 0) + 1 &&
        (!prior || (prior.native.threadId === native.threadId && prior.native.engine === native.engine)),
      gap,
    )
    const entries = collect(root)
    const names = new Set(entries.map((e) => e.name))
    const deleted = prior?.entries.map((e) => e.name).filter((n) => !names.has(n)) ?? []
    const body = JSON.stringify({ entries, native, deleted, parent: parent?.digest })
    const path = join(vault, id)
    privateDir(vault)
    if (!existsSync(path)) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      cipher.setAAD(binding)
      const content = Buffer.concat([cipher.update(body, 'utf8'), cipher.final()])
      durable(path, Buffer.concat([iv, cipher.getAuthTag(), content]))
      durable(vault)
    }
    const bytes = read(path, 12 * 1024 * 1024)
    const ref = { id, version, bytes: bytes.length, digest: sha(bytes) }
    check(open(scope, ref).body === body, gap)
    return ref
  }
  function restore(scope: string, ref: Checkpoint, dest: string) {
    const { entries, native } = open(scope, ref)
    check(!existsSync(dest), gap)
    const staging = mkdtempSync(join(dirname(dest), '.mira-stage-'))
    try {
      for (const dir of roots) mkdirSync(join(staging, dir), { mode: 0o700 })
      for (const entry of entries) {
        const path = join(staging, entry.name)
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
        durable(path, Buffer.from(entry.content, 'base64'), entry.mode)
        durable(dirname(path))
      }
      check(JSON.stringify(collect(staging)) === JSON.stringify(entries) && !existsSync(dest), gap)
      renameSync(staging, dest)
      durable(dirname(dest))
      return native
    } finally {
      if (existsSync(staging)) rmSync(staging, { recursive: true, force: true })
    }
  }
  function transmit(scope: string, ref: Checkpoint) {
    open(scope, ref)
    return read(join(vault, ref.id), 12 * 1024 * 1024)
  }
  function receive(scope: string, ref: Checkpoint, bytes: Buffer) {
    aad(scope, ref.id, ref.version)
    check(bytes.length === ref.bytes && bytes.length <= 12 * 1024 * 1024 && sha(bytes) === ref.digest, gap)
    privateDir(vault)
    durable(join(vault, ref.id), bytes)
    durable(vault)
    open(scope, ref)
  }
  return { initialize, save, restore, transmit, receive }
}
