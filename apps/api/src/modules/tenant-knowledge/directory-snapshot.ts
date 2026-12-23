import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'
import { type Actor, Failure, hash, id, parseObject, positive, requireThat, shape } from './access.ts'
import type { PlatformDatabase } from './database.ts'

export type Authority = {
  link_id: string
  endpoint_ref: string
  plan: string
  scope_hash: string
  snapshot_key: string
  stop_sequence: number
  digest: string
  due_ms: number
  success_ms: number
  changed_ms: number
  max_age_ms: number
}
type Entry = {
  object_id: string
  kind: 'org' | 'person'
  external_id: string
  member_id: string | null
  candidate_ref: string
  state: 'matched' | 'inactive' | 'pending'
}
type Snapshot = ReturnType<typeof parse>
export type Preview = ReturnType<typeof compare>

export function stale(link: Authority, now: number) {
  return now < link.changed_ms || now - link.success_ms >= link.max_age_ms
}

export function check(ok: unknown): asserts ok {
  requireThat(ok, 'DIRECTORY_CONFLICT')
}

function name(input: unknown) {
  requireThat(
    typeof input === 'string' &&
      input.trim() &&
      !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(input) &&
      [...input].length <= 128,
  )
  return input
}

// A trusted writer publishes one complete, bounded file via atomic rename.
function readFile(folder: string, tenant: string, suffix = '.json') {
  try {
    check(lstatSync(folder).isDirectory())
    const file = join(folder, id(tenant, true) + suffix)
    check(lstatSync(file).isFile())
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = fstatSync(fd)
      check(info.isFile() && info.size > 0 && info.size <= 65536)
      const bytes = Buffer.alloc(info.size + 1)
      let n = 0,
        count
      while ((count = readSync(fd, bytes, n, bytes.length - n, null)) > 0) n += count
      check(n === info.size)
      return bytes.subarray(0, n)
    } finally {
      closeSync(fd)
    }
  } catch (err) {
    if (err instanceof Failure) throw err
    throw new Failure('CAPABILITY_UNAVAILABLE')
  }
}

export function departure(folder: string | undefined, tenant: string, link: Authority | undefined) {
  requireThat(folder && link, 'CAPABILITY_UNAVAILABLE')
  const bytes = readFile(folder, tenant, '.stop.json')
  try {
    const data = parseObject(bytes)
    shape(
      data,
      'version',
      'tenant',
      'linkId',
      'scope',
      'sequence',
      'capturedAt',
      'externalId',
      'actor',
      'active',
      'proof',
    )
    check(
      data.version === 1 &&
        data.active === false &&
        data.tenant === tenant &&
        data.linkId === link.link_id &&
        hash(folder, tenant) === link.endpoint_ref &&
        hash(id(data.scope)) === link.scope_hash,
    )
    const actor = id(data.actor),
      externalId = id(data.externalId),
      sequence = positive(data.sequence),
      captured = positive(data.capturedAt)
    return {
      actor,
      externalId,
      sequence,
      captured,
      proof: id(data.proof),
      trigger: hash('departure', link.link_id, externalId, String(sequence)),
      digest: createHash('sha256').update(bytes).digest('hex'),
    }
  } catch {
    throw new Failure('DIRECTORY_CONFLICT')
  }
}

export function readSnapshot(folder: string | undefined, tenant: string, now: number) {
  requireThat(folder, 'CAPABILITY_UNAVAILABLE')
  const bytes = readFile(folder, tenant)
  try {
    return parse(bytes, hash(folder, tenant), tenant, now)
  } catch {
    throw new Failure('DIRECTORY_CONFLICT')
  }
}

function parse(bytes: Buffer, endpoint: string, tenant: string, now: number) {
  const data = parseObject(bytes)
  shape(
    data,
    'version',
    'tenant',
    'linkId',
    'scope',
    'sequence',
    'cursor',
    'capturedAt',
    'intervalSeconds',
    'maxAgeSeconds',
    'complete',
    'departments',
    'people',
  )
  requireThat(data.version === 1 && data.complete === true && data.tenant === tenant)
  const link = id(data.linkId),
    scope = id(data.scope),
    sequence = positive(data.sequence),
    cursor = id(data.cursor)
  const captured = positive(data.capturedAt),
    interval = positive(data.intervalSeconds),
    age = positive(data.maxAgeSeconds)
  requireThat(
    interval <= 86400 && age >= interval && age <= 2592000 && captured <= now && now - captured < age * 1000,
  )
  const { departments, people } = data
  requireThat(Array.isArray(departments) && departments.length && Array.isArray(people) && people.length)
  const org = new Map<string, string | null>()
  const entries: Entry[] = [],
    edges: string[][] = []
  for (const item of departments as unknown[]) {
    const hasParent = !!item && Object.hasOwn(item, 'parentId')
    shape(item, 'id', 'name', ...(hasParent ? ['parentId'] : []))
    const key = id(item.id),
      parent = hasParent ? id(item.parentId) : null,
      objectId = hash(link, 'org', key)
    requireThat(!org.has(key))
    org.set(key, parent)
    entries.push({
      object_id: objectId,
      kind: 'org',
      external_id: key,
      member_id: null,
      candidate_ref: hash(name(item.name), parent ?? ''),
      state: 'matched',
    })
    if (parent) edges.push([objectId, 'parent', hash(link, 'org', parent)])
  }
  const done = new Set<string>()
  for (const start of org.keys()) {
    const seen = new Set<string>()
    let current: string | null = start
    while (current && !done.has(current)) {
      requireThat(!seen.has(current) && org.has(current))
      seen.add(current)
      current = org.get(current)!
    }
    for (const item of seen) done.add(item)
  }
  const identities = new Set<string>(),
    actors = new Set<string>()
  for (const item of people as unknown[]) {
    const hasActor = !!item && Object.hasOwn(item, 'actor')
    shape(item, 'id', 'name', 'active', 'departmentId', ...(hasActor ? ['actor'] : []))
    const key = id(item.id),
      actor = hasActor ? id(item.actor) : null,
      department = id(item.departmentId),
      objectId = hash(link, 'person', key)
    requireThat(!identities.has(key) && org.has(department) && typeof item.active === 'boolean')
    identities.add(key)
    if (actor) {
      requireThat(!actors.has(actor))
      actors.add(actor)
    }
    entries.push({
      object_id: objectId,
      kind: 'person',
      external_id: key,
      member_id: actor,
      candidate_ref: hash(name(item.name), department, actor ?? ''),
      state: !item.active ? 'inactive' : actor ? 'matched' : 'pending',
    })
    if (item.active) edges.push([objectId, 'department', hash(link, 'org', department)])
  }
  const digest = createHash('sha256').update(bytes).digest('hex')
  const plan = hash('directory-plan', endpoint, link, scope, String(interval), String(age))
  return {
    tenant,
    endpoint,
    link,
    scope,
    sequence,
    cursor,
    captured,
    interval,
    age,
    departments,
    people,
    entries,
    edges,
    digest,
    plan,
  }
}

export function compare(
  db: PlatformDatabase,
  src: Snapshot,
  link: Authority | undefined,
  actors: Actor[],
  now: number,
) {
  const { tenant, sequence, plan } = src
  check(
    !link ||
      (link.link_id === src.link &&
        link.endpoint_ref === src.endpoint &&
        link.scope_hash === hash(src.scope) &&
        Number(link.snapshot_key) < sequence &&
        sequence >= link.stop_sequence &&
        link.success_ms <= src.captured &&
        now >= link.changed_ms &&
        !db.get('dirSeenCursor', tenant, src.link, src.cursor)),
  )
  const old = db.all('dirObjects', tenant, src.link) as Entry[]
  const unseen = new Map(old.map((e) => [e.object_id, e]))
  const assigned = new Map(old.filter((e) => e.member_id).map((e) => [e.member_id, e.object_id]))
  const configured = new Set(actors.map((a) => a.actor))
  const members = db.all('dirMembers', tenant)
  const stopped = new Set(
    members.filter((m) => m.state !== 'active' || Number(m.stop_rev) > 0).map((m) => m.member_id),
  )
  const floor = members.reduce((n, m) => n + Number(m.stop_rev), 0)
  const basis = actors.map((a) => [a.actor, a.team, a.admin, a.read].join('/')).sort()
  const entries = [...src.entries],
    add: string[] = [],
    changed: string[] = [],
    remove: string[] = []
  const expired = !!link && stale(link, now)
  let pending = 0,
    review = !link || expired || link.plan !== plan
  for (const item of entries) {
    const { member_id: actor, object_id: key, state } = item
    const prev = unseen.get(key)
    unseen.delete(key)
    if (item.kind === 'org') continue
    check(!prev?.member_id || prev.member_id === actor)
    if (actor) {
      check(!assigned.has(actor) || assigned.get(actor) === key)
      check(configured.has(actor) || (state === 'inactive' && prev?.member_id === actor))
      check(state === 'inactive' || (!stopped.has(actor) && prev?.state !== 'inactive'))
      if (prev && !prev.member_id) review = true
    }
    if (state === 'inactive') {
      if (prev?.state !== 'inactive') remove.push(key)
    } else {
      if (!prev) add.push(key)
      else if (prev.candidate_ref !== item.candidate_ref || prev.state !== state) changed.push(key)
      if (state === 'pending') pending++
    }
  }
  // Keep identity tombstones even when a later full snapshot omits the person.
  for (const prev of unseen.values()) {
    if (prev.state === 'inactive') continue
    entries.push({ ...prev, state: 'inactive' })
    if (prev.kind === 'person') remove.push(prev.object_id)
    review = true
  }
  review ||= remove.length > 1
  const signature = hash(
    src.digest,
    plan,
    link?.snapshot_key ?? '',
    String(floor),
    String(review),
    String(expired),
    ...basis,
  )
  return { src, entries, floor, add, changed, remove, pending, review, signature }
}
