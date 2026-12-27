import { createHmac } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import type { RuntimeGrant } from '@mira/contracts/execution'
import { allow, check } from '@mira/runner/guards'
import { acquireInstance } from '@mira/runner/instance'

type Receipt = { runId: string; instanceId: string }
type Plan = Pick<RuntimeGrant, 'scope' | 'allocationId' | 'resourceKey' | 'providerReceipt'> & {
  ticket: Receipt & { ownerEpoch: number }
}
type Mark = { name: string; uid: string; binding: string; proof: string }
const validReceipt = (uid: string) => typeof uid === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(uid)

function sign(key: string, ...parts: string[]) {
  return createHmac('sha256', Buffer.from(key, 'hex')).update(JSON.stringify(parts)).digest('hex')
}

function handle(compute: string, key: string, receipt: Receipt) {
  const id = sign(key, 'rehearsal-host', receipt.runId, receipt.instanceId)
  const folder = join(compute, 'run-' + id)
  const path = join(folder, 'instance.json')
  const opening = join(folder, 'opening')
  const end = join(folder, 'stopped')
  function read(source = path): Mark {
    const file = lstatSync(source)
    allow(file.isFile() && file.nlink === 1 && file.size < 2048)
    const marker: Mark = JSON.parse(readFileSync(source, 'utf8'))
    allow(
      /^guest-[a-zA-Z0-9_-]{6}$/.test(marker.name) &&
        (source === path ? validReceipt(marker.uid) : marker.uid === '') &&
        marker.proof === sign(key, id, marker.binding, marker.name, marker.uid),
    )
    return marker
  }
  function stopped(marker: Mark) {
    if (!existsSync(end)) return false
    const file = lstatSync(end)
    allow(file.isFile() && file.nlink === 1 && file.size === 64)
    return (
      readFileSync(end, 'utf8') === sign(key, 'stopped', marker.proof) &&
      !existsSync(join(folder, marker.name))
    )
  }
  return { id, folder, path, opening, end, read, stopped }
}

function privateDirectory(path: string) {
  const file = lstatSync(path)
  allow(file.isDirectory() && file.uid === process.getuid?.() && !(file.mode & 0o077))
}

// Local simulation only. A replacement must hold the OS lock on this exact run and
// match the original allocation before it can remove a guest abandoned by a dead worker.
export function rehearsalHost(compute: string, key: string, plan: Plan, create: boolean) {
  const { id, folder, path, opening, end, read, stopped } = handle(compute, key, plan.ticket)
  const binding = sign(key, plan.scope, plan.allocationId, plan.resourceKey, String(plan.ticket.ownerEpoch))
  if (create) mkdirSync(folder, { mode: 0o700 })
  privateDirectory(folder)
  const lock = acquireInstance(folder)
  let prepared = false
  function record(file: string, root: string, uid: string) {
    const name = basename(root)
    check(root === join(folder, name) && /^guest-[a-zA-Z0-9_-]{6}$/.test(name))
    privateDirectory(root)
    writeFileSync(file, JSON.stringify({ name, uid, binding, proof: sign(key, id, binding, name, uid) }), {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    })
  }
  // Consume the signed reservation before any guest work. A missing active
  // marker must never become permission to adopt an unrelated directory.
  function reservation(expectedRoot?: string) {
    const marker = read(opening)
    const root = join(folder, marker.name)
    allow(marker.binding === binding && (!expectedRoot || root === expectedRoot))
    privateDirectory(root)
    allow(!readdirSync(root).length && !existsSync(path))
    return { marker, root }
  }
  function bind(uid: string, expectedRoot?: string) {
    const { root } = reservation(expectedRoot)
    allow(!plan.providerReceipt || uid === plan.providerReceipt)
    record(path, root, uid)
    unlinkSync(opening)
  }
  function original() {
    const marker = read()
    allow(marker.binding === binding && (!plan.providerReceipt || marker.uid === plan.providerReceipt))
    return marker
  }
  function markStopped(marker: Mark) {
    check(!existsSync(join(folder, marker.name)))
    if (!stopped(marker))
      writeFileSync(end, sign(key, 'stopped', marker.proof), { flag: 'wx', mode: 0o600, flush: true })
  }
  const closed = () => markStopped(original())
  return {
    folder,
    prepare() {
      check(create && !prepared)
      const root = mkdtempSync(join(folder, 'guest-'))
      record(opening, root, '')
      prepared = true
      return root
    },
    cancelReservation(root: string) {
      check(create && prepared && !plan.providerReceipt)
      const { marker } = reservation(root)
      rmdirSync(root)
      markStopped(marker)
    },
    opened(root: string, uid: string) {
      check(create && validReceipt(uid))
      if (prepared) bind(uid, root)
      else record(path, root, uid)
    },
    reconcile(uid: string) {
      check(!create && validReceipt(uid))
      if (!existsSync(path)) bind(uid)
      allow(original().uid === uid)
    },
    closed,
    receipt() {
      return original().uid
    },
    stopOrphan() {
      check(!create)
      const marker = original()
      if (stopped(marker)) return
      const guest = join(folder, marker.name)
      privateDirectory(guest)
      const data = join(guest, 'data')
      if (existsSync(data)) {
        privateDirectory(data)
        acquireInstance(data).close()
      }
      rmSync(guest, { recursive: true })
      closed()
    },
    close() {
      lock.close()
    },
  }
}

export function forgetHost(compute: string, key: string, receipt: Receipt) {
  const { folder, path, opening, read, stopped } = handle(compute, key, receipt)
  if (!existsSync(folder)) return
  privateDirectory(folder)
  const lock = acquireInstance(folder)
  try {
    check(stopped(read(existsSync(path) ? path : opening)))
  } finally {
    lock.close()
  }
  rmSync(folder, { recursive: true })
}
