import { mkdirSync } from 'node:fs'
import { z } from 'zod'
import { ensure, secret, sha } from '../../shared/src/authority.ts'
import type { Connection } from '../../shared/src/repository.ts'
import { identityQueries } from './repository.generated.ts'
import { Directory, passwordHash, settings, user, type Config, type User } from './store.ts'

function populateDirectory(db: Connection, cfg: Config, users: Pick<User, 'id' | 'clients' | 'actions'>[]) {
  const org = cfg.tenant
  const subjects = identityQueries(db).addIamSubject
  for (const user of users) {
    const mapping = cfg.federation?.mappings.find((m) => m.account === user.id)
    const position = cfg.custody.some((g) => g.duty?.position === user.id)
    subjects({
      org,
      subject: user.id,
      kind: position ? 'position' : 'person',
      external: mapping?.sub ?? user.id,
    })
  }
  for (const group of cfg.directory?.subjects ?? [])
    subjects({ org, subject: group.id, kind: group.kind, external: group.id })
  for (const edge of cfg.directory?.edges ?? []) {
    ensure(
      edge.member !== edge.parent &&
        cfg.directory?.subjects.some((s) => s.id === edge.parent && ['group', 'department'].includes(s.kind)),
      400,
      'invalid_hierarchy',
    )
    identityQueries(db).addIamEdge({ org, member: edge.member, parent: edge.parent })
  }
  const cycle = identityQueries(db).hasReachableSubjectsByMember({ org })
  ensure(!cycle, 400, 'invalid_hierarchy')
  ensure(
    !cfg.directory || cfg.directory.applications.every((app) => cfg.clients.some((c) => c.id === app.appId)),
    400,
    'unknown_application',
  )
  for (const c of cfg.clients) {
    const app = cfg.directory?.applications.find((a) => a.appId === c.id)
    const version = app?.version ?? 1
    identityQueries(db).addIamApp({ org, app: c.id, version, audience: c.resource ?? c.id })
    const addAction = identityQueries(db).addIamAction
    const addRole = identityQueries(db).addIamRole
    const addRule = identityQueries(db).addIamRoleAction
    const addGrant = identityQueries(db).addIamAssignment
    // The bootstrap list only seeds an explicit application role once.
    // An explicit directory is closed by default for every unlisted app.
    const singleLogin = cfg.clients.filter((x) => x.redirect && !x.resource).length === 1
    const defaults = cfg.directory
      ? []
      : users
          .filter((u) => u.clients.includes(c.id))
          .map((u) => ({
            id: u.id,
            allow: u.actions.filter(
              (x) =>
                x !== 'iam.admin' &&
                (c.resource
                  ? c.scopes.includes(x)
                  : !!c.redirect && (c.actionCatalog?.includes(x) ?? singleLogin)),
            ),
            deny: [],
          }))
    const actions = app?.actions ?? new Set(defaults.flatMap((r) => r.allow))
    for (const code of actions)
      addAction({
        org,
        app: c.id,
        version,
        action: code,
        digest: sha(JSON.stringify([org, c.id, version, code])),
      })
    for (const r of app?.roles ?? defaults) {
      addRole({ org, app: c.id, role: r.id })
      for (const effect of ['allow', 'deny'] as const)
        for (const code of new Set(r[effect]))
          addRule({ org, app: c.id, role: r.id, version, action: code, effect })
    }
    for (const g of app?.assignments ??
      defaults.map((r) => ({ id: r.id, subject: r.id, role: r.id, from: 0, until: Number.MAX_SAFE_INTEGER })))
      addGrant({
        org,
        app: c.id,
        grantId: g.id,
        subject: g.subject,
        role: g.role,
        starts: g.from,
        ends: g.until,
      })
  }
}

export async function initialize(raw: unknown, accounts: unknown) {
  const cfg = settings.parse(raw)
  const users = z
    .array(user.extend({ password: user.shape.password.optional() }))
    .min(1)
    .parse(accounts)
  const mapped = new Set(cfg.federation?.mappings.map((x) => x.account))
  ensure([...mapped].every((id) => users.some((p) => p.id === id && !p.actions.includes('iam.admin'))))
  for (const p of users) {
    ensure(mapped.has(p.id) ? p.password === undefined : !!p.password)
    if (cfg.federation && !mapped.has(p.id)) ensure(p.clients.length === 0)
  }
  ensure(users.some((p) => p.active && p.actions.includes('iam.admin')))
  const hashed = await Promise.all(users.map((p) => passwordHash(p.password ?? secret())))
  mkdirSync(cfg.folder, { recursive: true, mode: 0o700 })
  const directory = new Directory(cfg, true)
  try {
    directory.write(() => {
      for (const [i, p] of users.entries()) {
        ensure(p.clients.every((c) => cfg.clients.some((client) => client.id === c && client.redirect)))
        identityQueries(directory.db).addPeople({
          id: p.id,
          name: p.name,
          hash: hashed[i],
          active: Number(p.active),
          clients: JSON.stringify(p.clients),
          actions: JSON.stringify(p.actions),
        })
      }
      populateDirectory(directory.db, cfg, users)
    })
  } finally {
    directory.db.close()
  }
}
