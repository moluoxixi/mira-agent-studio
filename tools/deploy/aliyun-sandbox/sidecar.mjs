// Host-only storage for the local fixture. No sandbox route can address a sealed copy.
import { createHash, randomUUID } from 'node:crypto'
import { dataPlane, expire, provision, requireThat } from './state.mjs'

const installations = new WeakMap()
const validId = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(value)
const sha = (data) => createHash('sha256').update(data).digest('hex')

function approved(slot, copy, version) {
  const sealed = slot?.copies.get(copy?.id)
  requireThat(
    sealed &&
      sealed.version === version &&
      copy.version === version &&
      copy.bytes === sealed.data.length &&
      copy.digest === sealed.digest &&
      sha(sealed.data) === sealed.digest,
    403,
  )
  return sealed
}

function prepare(team, stores, input) {
  const {
    binding,
    workspaceId,
    writerEpoch,
    request,
    version,
    metadata,
    candidateId,
    mountId,
    sandboxID,
    base,
  } = input
  requireThat(
    validId(workspaceId) &&
      validId(mountId) &&
      validId(candidateId) &&
      Number.isSafeInteger(writerEpoch) &&
      writerEpoch > 0 &&
      metadata?.['fc.sandbox.storage.agenticfs'],
  )
  let slot = stores.get(binding)
  if (slot) {
    requireThat(
      slot.workspaceId === workspaceId &&
        writerEpoch > slot.writerEpoch &&
        !slot.copies.has(candidateId) &&
        JSON.stringify(metadata) === JSON.stringify(slot.witness.metadata),
      403,
    )
    if (sandboxID !== undefined)
      requireThat(slot.closed && request === slot.request && validId(sandboxID), 403)
  } else {
    requireThat(version === 0 && base === undefined && sandboxID === undefined)
    slot = { workspaceId, copies: new Map(), witness: provision(team, metadata, binding, 0) }
  }
  // An upload can outlive a lost save. The control plane selects the exact id and digest, never the newest upload.
  if (version) approved(slot, base, version)
  else requireThat(base === undefined)
  slot.witness.replace(request, sandboxID, [])
  Object.assign(slot, {
    writerEpoch,
    request,
    version,
    candidateId,
    mountId,
    baseId: base?.id,
    closed: false,
    hydrated: false,
  })
  stores.set(binding, slot)
  return { clientID: slot.witness.clientID, binding, version, metadata: slot.witness.metadata }
}

function seal(stores, slot, copy, value) {
  requireThat(
    slot.hydrated &&
      copy?.id === slot.candidateId &&
      !slot.copies.has(copy.id) &&
      copy.version === slot.version + 1 &&
      Number.isSafeInteger(copy.bytes) &&
      copy.bytes > 0 &&
      copy.bytes <= 12 * 1024 * 1024 &&
      typeof value === 'string' &&
      value.length === Math.ceil(copy.bytes / 3) * 4,
  )
  const data = Buffer.from(value, 'base64')
  requireThat(data.length === copy.bytes && data.toString('base64') === value && sha(data) === copy.digest)
  let size = data.length
  for (const workspace of stores.values())
    for (const item of workspace.copies.values()) size += item.data.length
  requireThat(size <= 128 * 1024 * 1024, 413)
  slot.copies.set(copy.id, { data, digest: copy.digest, version: copy.version })
  slot.version = copy.version
  return approved(slot, copy, slot.version).digest
}

export function createSidecar(team, apiUrl, apiKey, now = Date.now) {
  const stores = installations.get(team) ?? new Map()
  installations.set(team, stores)
  const profile = {
    apiUrl,
    apiKey,
    clientID: team.id,
    region: 'cn-test',
    account: 'simulation',
    templateID: 'template-aliyun',
  }
  async function handle(input) {
    const { binding, action, version, name, request, sandboxID } = input
    requireThat(
      /^[0-9a-f]{64}$/.test(binding) && Number.isSafeInteger(version) && version >= 0 && validId(request),
    )
    if (action === 'prepare') return prepare(team, stores, input)
    const slot = stores.get(binding)
    if (action === 'recovery') {
      expire(team, now())
      if (!slot || slot.request !== request || (slot.version !== version && slot.version !== version + 1))
        return null
      const observations = []
      for (const [id, box] of team.boxes) {
        if (box.metadata['mira-request'] !== request) continue
        if (box.active?.binding !== binding) return null
        observations.push({ id, terminated: false, version: slot.version })
      }
      for (const [id, proof] of team.retired) {
        if (proof.request !== request) continue
        if (proof.binding !== binding) return null
        observations.push({ id, terminated: true, version: slot.version })
      }
      return observations.length === 1 ? observations[0] : null
    }
    requireThat(slot && slot.request === request)
    const { witness } = slot
    if (action === 'terminated') {
      expire(team, now())
      const proof = team.retired.get(sandboxID)
      // A dropped seal acknowledgement does not erase independent evidence that compute stopped.
      if (
        (slot.version !== version && slot.version !== version + 1) ||
        proof?.request !== request ||
        proof?.binding !== binding ||
        team.boxes.has(sandboxID)
      )
        return false
      witness.replace(request, undefined, [])
      slot.closed = true
      return true
    }
    requireThat(
      !slot.closed &&
        slot.version === version &&
        input.workspaceId === slot.workspaceId &&
        input.writerEpoch === slot.writerEpoch &&
        input.candidateId === slot.candidateId &&
        input.mountId === slot.mountId,
      403,
    )
    switch (action) {
      case 'read':
        return (await witness.read(name))?.toString('base64') ?? null
      case 'write':
        await witness.write(name, Buffer.from(input.value, 'base64'))
        return true
      case 'remove':
        await witness.remove(name)
        return true
    }
    const box = team.boxes.get(sandboxID)
    requireThat(box && box.active?.binding === binding && box.metadata['mira-request'] === request, 403)
    switch (action) {
      case 'restore':
        requireThat(!slot.hydrated && slot.baseId && input.copy?.id === slot.baseId, 403)
        return approved(slot, input.copy, version).data.toString('base64')
      case 'hydrate':
        requireThat(!slot.hydrated)
        witness.replace(request, sandboxID, input.entries)
        slot.hydrated = true
        return true
      case 'seal':
        return seal(stores, slot, input.copy, input.value)
      case 'revoke': {
        requireThat(slot.copies.has(slot.candidateId))
        const old = { 'x-access-token': box.token, 'e2b-sandbox-id': box.sandboxID }
        box.token = 'mock-envd-' + randomUUID().replaceAll('-', '')
        // An independent attempt with the previous token must now be rejected.
        try {
          dataPlane([team], old, true, null, undefined, now())
          return false
        } catch (error) {
          requireThat(error.code === 401)
        }
        witness.replace(request, sandboxID, [])
        slot.closed = true
        team.stats.revoked++
        return true
      }
      default:
        throw Error('unknown sidecar request')
    }
  }
  return { profile, handle, stats: () => ({ ...team.stats }) }
}
