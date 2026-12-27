import { identityQueries } from './repository.generated.ts'
import type { Connection } from '../../shared/src/repository.ts'
import { z } from 'zod'
import { id, seconds } from '../../shared/src/authority.ts'

export const applicationAction = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{1,120}$/)
  .refine((x) => x !== 'iam.admin')
const role = z.strictObject({
  id,
  allow: z.array(applicationAction).default([]),
  deny: z.array(applicationAction).default([]),
})
const assignment = z
  .strictObject({
    id,
    subject: id,
    role: id,
    from: z.int().nonnegative().default(0),
    until: z.int().positive().default(Number.MAX_SAFE_INTEGER),
  })
  .refine((x) => x.from < x.until)
const application = z.strictObject({
  appId: id,
  version: z.int().positive(),
  actions: z.array(applicationAction),
  roles: z.array(role),
  assignments: z.array(assignment),
})
export const directory = z
  .strictObject({
    subjects: z
      .array(z.strictObject({ id, kind: z.enum(['group', 'department', 'position', 'service']) }))
      .default([]),
    edges: z.array(z.strictObject({ member: id, parent: id })).default([]),
    applications: z.array(application),
  })
  .refine((x) => new Set(x.applications.map((a) => a.appId)).size === x.applications.length)

export function entitlements(db: Connection, org: string, app: string, subject: string) {
  const now = seconds()
  const rows = identityQueries(db).listReachableSubjectsByRevoked({ subject, org, app, ends: now })
  const allow = new Set<string>(),
    deny = new Set<string>()
  let expiresAt = now + 5
  for (const row of rows) {
    if (Number(row.starts) > now) {
      expiresAt = Math.min(expiresAt, Number(row.starts))
      continue
    }
    expiresAt = Math.min(expiresAt, Number(row.ends))
    if (row.effect === 'deny') deny.add(String(row.action))
    else allow.add(String(row.action))
  }
  return { allow: [...allow].filter((x) => !deny.has(x)), deny: [...deny], expiresAt }
}
