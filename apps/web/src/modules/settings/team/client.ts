import { platformApi as paths } from './api.ts'
import { PlatformError } from '../../../utils/request/platform.ts'
import { checked, endpoint, rows } from '../../management/governance/public.ts'

const page = { items: 'array', next: 'string?' } as const
const spaces = endpoint(paths.list, {
  ...page,
  mode: 'string',
  modeEpoch: 'number',
  settingsRevision: 'number',
  validUntil: 'number',
  repairFrom: 'string?',
  gap: 'string?',
  pending: 'object?',
})
const members = endpoint(paths.members, page)
const candidates = endpoint(paths.candidates, page)
const report = {
  mode: 'string',
  modeEpoch: 'number',
  previewId: 'string',
  digest: 'string',
  expiresAt: 'number',
  ready: 'boolean',
  changes: 'array',
  unmatched: 'array',
  affectedOwners: 'array',
} as const

export async function listSpaces(after?: string) {
  const data = await spaces({ after })
  if (data.repairFrom !== undefined) {
    const sequence = Number(data.repairFrom.split('-')[2])
    if (
      data.mode !== 'push' ||
      !Number.isSafeInteger(sequence) ||
      sequence < 0 ||
      data.repairFrom !== `SP1-${data.modeEpoch}-${sequence}`
    )
      throw new PlatformError(502, 'BAD_RESPONSE')
  }
  const pending = data.pending && checked(data.pending, { ...report, proposedByMe: 'boolean' })
  const changes = rows(pending?.changes ?? [], {
    spaceId: 'string',
    added: 'number',
    removed: 'number',
    name: 'string',
    state: 'string',
    externalSpaceId: 'string',
  })
  return {
    ...data,
    pending,
    changes,
    items: rows(data.items, {
      spaceId: 'string',
      name: 'string',
      state: 'string',
      isMember: 'number',
      owner: 'string?',
      gap: 'string?',
      revision: 'number',
    }),
  }
}

export async function listPeople(spaceId: string, after?: string) {
  const data = await members({ spaceId, after })
  return { next: data.next, items: rows(data.items, { actor: 'string', role: 'string', epoch: 'number' }) }
}

export async function listCandidates(after?: string) {
  const data = await candidates({ after })
  return { next: data.next, items: rows(data.items, { actor: 'string' }) }
}

const revision = { spaceId: 'string', revision: 'number' } as const
export const changeSpace = {
  create: endpoint(paths.create, revision),
  rename: endpoint(paths.rename, revision),
  add: endpoint(paths.add, revision),
  remove: endpoint(paths.remove, revision),
  role: endpoint(paths.role, revision),
  appoint: endpoint(paths.appoint, revision),
  transfer: endpoint(paths.transfer, revision),
}
export const previewMode = endpoint(paths.preview, report)
export const commitMode = endpoint(paths.commit, { mode: 'string', modeEpoch: 'number' })
export const cancelMode = endpoint(paths.cancel, {
  mode: 'string',
  modeEpoch: 'number',
  cancelled: 'boolean',
})
export const integrationStatus = endpoint(paths.integration, {
  tenant: 'string',
  source: 'string',
  authorityEpoch: 'number',
  events: 'boolean',
  directory: 'boolean',
  gap: 'number',
  frozen: 'boolean',
})
