import { createHash, randomUUID } from 'node:crypto'
import { posix } from 'node:path'

export class ApiError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}
export function requireThat(condition, code = 400, message = 'Invalid request') {
  if (!condition) throw new ApiError(code, message)
}
function fields(data, names) {
  requireThat(
    data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      Object.keys(data).every((k) => names.includes(k)),
  )
  return data
}
function dictionary(value = {}) {
  requireThat(value && typeof value === 'object' && !Array.isArray(value))
  const entries = Object.entries(value)
  requireThat(
    entries.length <= 128 &&
      entries.every(([k, v]) => k && k.length <= 128 && typeof v === 'string' && v.length <= 4096),
  )
  return value
}
const id = () => randomUUID().replaceAll('-', '')
const day = 86400000
const pauseRetention = 7 * day
const defaultTimeout = 300
const validTemplate = new Set(['code-interpreter-v1', 'template-aliyun', 'base'])
const fileBudget = 32 * 1024 * 1024
function ttl(seconds) {
  requireThat(
    Number.isInteger(seconds) && seconds >= 1 && seconds <= 86400,
    400,
    'Expected a timeout in seconds',
  )
  return seconds * 1000
}
function absolute(path) {
  requireThat(
    typeof path === 'string' &&
      path.trim() === path &&
      path.length <= 512 &&
      path.startsWith('/') &&
      !path.endsWith('/') &&
      !/[\x00-\x1f\\\x7f]/.test(path) &&
      posix.normalize(path) === path,
    400,
    'Invalid sandbox path',
  )
}
const below = (path, dir) => path === dir || path.startsWith(dir + '/')
function validateMounts(team, old, extra, localFiles = []) {
  requireThat(Array.isArray(extra) && extra.length > 0)
  const proposed = [...old]
  for (const item of extra) {
    const { name, path } = fields(item, ['name', 'path'])
    requireThat(typeof name === 'string' && name, 400, 'Volume name required')
    requireThat(team.volumes.has(name), 404, 'Volume not found')
    absolute(path)
    // The mock accepts only the recommended roots. This is narrower than the cloud.
    requireThat(
      /^\/(mnt|home|data|tmp)\//.test(path) && !path.split('/').some((s) => s.startsWith('.')),
      400,
      'Unsupported mount path',
    )
    requireThat(!proposed.some((m) => below(path, m.path) || below(m.path, path)), 400, 'Mount paths overlap')
    // Both OSS fixtures use nonempty=false. Do not hide a local checkpoint
    // during a late mount, or let a file serve as a directory component.
    requireThat(
      !localFiles.some((key) => below(key, path) || below(path, key)),
      400,
      'Mount target is occupied',
    )
    proposed.push({ name, path })
  }
  // Only named OSS fixtures are registered here. No actual storage credentials.
  requireThat(proposed.length <= 5, 400, 'Too many OSS mounts')
  return proposed
}
function resume(box, at, timeout = defaultTimeout) {
  const end = at + ttl(timeout)
  const paused = box.state === 'paused'
  const activeSince = paused ? at : box.activeSince
  requireThat(end - activeSince <= day, 400, 'Active time limit exceeded')
  box.activeSince = activeSince
  box.end = end
  box.state = 'running'
  delete box.pausedAt
  return paused
}
function pause(box, at) {
  requireThat(box.state === 'running', 409, 'Already paused')
  box.pausedAt = at
  box.state = 'paused'
}
const freshStore = () => ({ files: new Map(), size: 0 })
export function newTeam() {
  return {
    id: 'team-' + id(),
    boxes: new Map(),
    retired: new Map(),
    stats: { create: 0, connect: 0, delete: 0, revoked: 0 },
    cursors: new Map(),
    agentic: new Map(),
    volumes: new Map([
      ['mira-session', freshStore()],
      ['mira-data', freshStore()],
    ]),
  }
}

// The storage witness lives outside the sandbox API, scoped to one mock team.
export function provision(team, metadata, binding, version) {
  const key = metadata['fc.sandbox.storage.agenticfs']
  requireThat(team && key && !team.agentic.has(key))
  let store = { ...freshStore(), binding, metadata }
  team.agentic.set(key, store)
  function path(name) {
    requireThat(/^(workspace|artifacts|harness)\//.test(name))
    absolute('/' + name)
    return '/' + name
  }
  return {
    clientID: team.id,
    binding,
    version,
    metadata,
    // Replace the entire active view at once. A failed validation leaves the old view untouched.
    replace(request, sandboxID, entries) {
      requireThat(Array.isArray(entries) && entries.length <= 512)
      const attached = [...team.boxes.values()].filter((box) => box.active === store)
      requireThat(
        sandboxID === undefined
          ? attached.length === 0
          : attached.length === 1 &&
              attached[0].sandboxID === sandboxID &&
              attached[0].metadata['mira-request'] === request,
        403,
      )
      const next = { ...freshStore(), binding, metadata, request }
      const names = new Set()
      for (const entry of entries) {
        const key = path(entry.name)
        const canonical = key.normalize('NFC').toLowerCase()
        requireThat(
          !names.has(canonical) && typeof entry.content === 'string' && entry.content.length <= 2796204,
        )
        const bytes = Buffer.from(entry.content, 'base64')
        requireThat(
          bytes.length === entry.bytes &&
            bytes.length <= 2 * 1024 * 1024 &&
            bytes.toString('base64') === entry.content &&
            createHash('sha256').update(bytes).digest('hex') === entry.hash,
        )
        names.add(canonical)
        next.size += bytes.length
        requireThat(next.size <= 8 * 1024 * 1024)
        next.files.set(key, bytes)
      }
      for (const name of names) {
        for (let dir = posix.dirname(name); dir !== '/'; dir = posix.dirname(dir))
          requireThat(!names.has(dir))
      }
      requireThat(usage(team) - store.size + next.size <= fileBudget)
      team.agentic.set(key, next)
      for (const box of attached) box.active = next
      store = next
    },
    read: async (name) => {
      const data = store.files.get(path(name))
      return data && Buffer.from(data)
    },
    write: async (name, bytes) => {
      const key = path(name)
      requireThat(
        bytes.length <= 2 * 1024 * 1024 && store.files.size < 512 && store.size + bytes.length <= fileBudget,
      )
      store.size += bytes.length - (store.files.get(key)?.length ?? 0)
      store.files.set(key, Buffer.from(bytes))
    },
    remove: async (name) => {
      const key = path(name)
      store.size -= store.files.get(key)?.length ?? 0
      store.files.delete(key)
    },
  }
}

export function expire(team, at) {
  for (const [key, box] of team.boxes) {
    if (box.state === 'running' && box.end <= at) {
      if (box.lifecycle.onTimeout === 'pause') pause(box, box.end)
      else {
        if (box.active)
          team.retired.set(key, { request: box.metadata['mira-request'], binding: box.active.binding })
        team.boxes.delete(key)
      }
    }
    if (box.state === 'paused' && box.pausedAt + pauseRetention <= at) team.boxes.delete(key)
  }
  for (const [key, cursor] of team.cursors) if (cursor.expires <= at) team.cursors.delete(key)
}

function identity(box) {
  return {
    sandboxID: box.sandboxID,
    templateID: box.templateID,
    clientID: box.clientID,
    envdVersion: '0.6.2',
  }
}
function connection(box) {
  return { ...identity(box), domain: 'sandbox.invalid', envdAccessToken: box.token }
}
function summary(box) {
  return {
    ...identity(box),
    state: box.state,
    cpuCount: 2,
    memoryMB: 2048,
    diskSizeMB: 4096,
    startedAt: new Date(box.created).toISOString(),
    endAt: new Date(box.end).toISOString(),
    metadata: box.metadata,
  }
}
function detail(box) {
  return {
    ...summary(box),
    domain: 'sandbox.invalid',
    allowInternetAccess: box.internet,
    network: box.network,
    lifecycle: box.lifecycle,
    volumeMounts: box.mounts,
  }
}
export function create(team, body, at, v2) {
  fields(body, [
    'templateID',
    'envVars',
    'metadata',
    'timeout',
    'autoPause',
    'autoPauseMemory',
    'autoResume',
    'volumeMounts',
    'allow_internet_access',
    'network',
    ...(v2 ? [] : ['secure']),
  ])
  const {
    templateID,
    metadata,
    timeout = v2 ? defaultTimeout : 15,
    autoPause = false,
    autoResume = { enabled: false },
    network = { allowPublicTraffic: true },
  } = body
  requireThat(typeof templateID === 'string' && templateID)
  requireThat(validTemplate.has(templateID), 404, 'Template not found')
  fields(autoResume, ['enabled'])
  requireThat(
    typeof autoPause === 'boolean' &&
      typeof autoResume.enabled === 'boolean' &&
      (!autoResume.enabled || autoPause),
  )
  requireThat(
    body.autoPauseMemory === undefined || body.autoPauseMemory === true,
    400,
    'Disk-only pause is unavailable',
  )
  requireThat(body.secure === undefined || body.secure === true)
  requireThat(body.allow_internet_access === undefined || typeof body.allow_internet_access === 'boolean')
  fields(network, ['allowPublicTraffic'])
  requireThat(typeof network.allowPublicTraffic === 'boolean')
  requireThat(team.boxes.size < 128, 429, 'Local mock capacity reached')
  dictionary(body.envVars) // Never retain or echo process secrets. No code runs here.
  const key = metadata?.['fc.sandbox.storage.agenticfs']
  const active = team.agentic.get(key)
  if (key !== undefined) {
    requireThat(
      active &&
        (!active.request ||
          (active.request === metadata['mira-request'] &&
            ![...team.boxes.values()].some((box) => box.active === active))) &&
        !body.volumeMounts &&
        Object.entries(active.metadata).every(([name, value]) => metadata[name] === value),
      403,
      'Unverified mount',
    )
  }
  const box = {
    sandboxID: 'mock' + id(),
    templateID,
    clientID: team.id,
    created: at,
    activeSince: at,
    token: 'mock-envd-' + id(),
    state: 'running',
    metadata: dictionary(metadata),
    internet: body.allow_internet_access ?? true,
    network,
    active,
    lifecycle: { onTimeout: autoPause ? 'pause' : 'kill', autoResume: autoResume.enabled },
    mounts: body.volumeMounts === undefined ? [] : validateMounts(team, [], body.volumeMounts),
    local: freshStore(),
  }
  resume(box, at, timeout)
  // Aliyun explicitly does not deduplicate create. Reconcile by metadata.
  team.boxes.set(box.sandboxID, box)
  team.stats.create++
  return [201, connection(box)]
}
function decoded(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    throw new ApiError(400, 'Malformed metadata filter')
  }
}
export function list(team, params, at, v2) {
  const allowed = v2 ? ['metadata', 'limit', 'state', 'nextToken'] : ['metadata']
  const known = [...params.keys()]
  requireThat(
    known.every((k) => allowed.includes(k) && (k === 'state' || params.getAll(k).length === 1)),
    400,
    'Unsupported list filter',
  )
  const filter = Array.from(new URLSearchParams(params.get('metadata') ?? ''), ([k, v]) => [
    decoded(k),
    decoded(v),
  ])
  const states = v2 ? params.getAll('state') : ['running']
  requireThat(states.every((s) => s === 'running' || s === 'paused'))
  const size = params.get('limit') ?? '20'
  requireThat(/^[1-9][0-9]{0,2}$/.test(size) && Number(size) <= 100)
  const limit = Number(size)
  const query = JSON.stringify([filter, states, limit])
  const token = params.get('nextToken')
  const cursor = team.cursors.get(token)
  requireThat(token === null || cursor?.query === query, 400, 'Invalid cursor')
  const matching = [...team.boxes.values()]
    .reverse()
    .filter(
      (box) =>
        (!states.length || states.includes(box.state)) &&
        filter.every(([k, v]) => Object.hasOwn(box.metadata, k) && box.metadata[k] === v),
    )
  const remaining = cursor ? matching.filter((b) => cursor.ids.has(b.sandboxID)) : matching
  const headers = {}
  if (v2 && remaining.length > limit) {
    requireThat(team.cursors.size < 1024, 429, 'Local cursor limit reached')
    const next = id()
    team.cursors.set(next, {
      query,
      ids: new Set(remaining.slice(limit).map((b) => b.sandboxID)),
      expires: at + 60000,
    })
    headers['X-Next-Token'] = next
  }
  return [200, (v2 ? remaining.slice(0, limit) : remaining).map(summary), headers]
}
export function manage(team, sandboxID, op, body, at) {
  const box = team.boxes.get(sandboxID)
  requireThat(box, 404, 'Sandbox not found')
  switch (op) {
    case 'GET':
      return [200, detail(box)]
    case 'DELETE':
      team.stats.delete++
      team.retired.set(sandboxID, { request: box.metadata['mira-request'], binding: box.active?.binding })
      team.boxes.delete(sandboxID)
      return [204]
    case 'connect': {
      fields(body, ['timeout', 'memory'])
      requireThat(body.memory === undefined || body.memory === true, 400, 'Reboot not supported')
      const restored = resume(box, at, body.timeout)
      team.stats.connect++
      return [restored ? 201 : 200, connection(box)]
    }
    case 'timeout':
      fields(body, ['timeout'])
      requireThat(box.state === 'running', 409, 'Sandbox is paused')
      requireThat(Object.hasOwn(body, 'timeout'))
      resume(box, at, body.timeout)
      return [204]
    case 'pause':
      fields(body, ['memory'])
      requireThat(body.memory === undefined || body.memory === true, 400, 'Disk-only pause is unavailable')
      pause(box, at)
      return [204]
    case 'fc-volume-mounts':
      requireThat(!box.active, 409, 'Dynamic mount already active')
      fields(body, ['namedVolumeMounts'])
      requireThat(box.state === 'running', 409, 'Sandbox is paused')
      box.mounts = validateMounts(team, box.mounts, body.namedVolumeMounts, [...box.local.files.keys()])
      return [204]
    default:
      throw new ApiError(501, 'Not implemented by this local mock')
  }
}

function usage(team) {
  return (
    [...team.boxes.values()].reduce((n, b) => n + b.local.size, 0) +
    [...team.volumes.values(), ...team.agentic.values()].reduce((n, v) => n + v.size, 0)
  )
}

export function dataPlane(teams, headers, health, path, bytes, at) {
  const sandbox = headers['e2b-sandbox-id']
  const team = teams.find((t) => t.boxes.has(sandbox))
  requireThat(team, health ? 502 : 404, 'Sandbox not found')
  const box = team.boxes.get(sandbox)
  requireThat(box.token === headers['x-access-token'], 401, 'Invalid data token')
  if (box.state === 'paused' && box.lifecycle.autoResume) resume(box, at)
  requireThat(box.state === 'running', health ? 502 : 409, 'Sandbox is paused')
  if (health) return [204]
  absolute(path)
  const mount = box.mounts.find((m) => below(path, m.path))
  requireThat(!mount || path !== mount.path)
  if (box.active) requireThat(/^\/mnt\/mira\/(workspace|artifacts|harness)\/.+/.test(path), 403)
  const store = box.active ?? (mount ? team.volumes.get(mount.name) : box.local)
  const key = box.active ? path.slice('/mnt/mira'.length) : mount ? path.slice(mount.path.length) : path
  const previous = store.files.get(key)
  if (bytes === undefined) {
    requireThat(previous !== undefined, 404, 'File not found')
    return [200, previous]
  }
  const used = usage(team)
  const delta = bytes.length - (previous?.length ?? 0)
  requireThat(
    used + delta <= fileBudget && (previous || store.files.size < 512),
    413,
    'Local file limit exceeded',
  )
  store.files.set(key, bytes)
  store.size += delta
  return [200, [{ name: posix.basename(path), path, type: 'file' }]]
}
