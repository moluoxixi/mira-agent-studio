import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { ensure, id, seconds, sha } from '../../shared/src/authority.ts'
import type { Config } from './store.ts'

const action = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{1,120}$/)
  .refine((x) => x !== 'iam.admin')
const role = z.strictObject({
  id,
  allow: z.array(action).default([]),
  deny: z.array(action).default([]),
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
  actions: z.array(action),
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

type Account = { id: string; clients: string[]; actions: string[] }

// Native OAuth sessions, one-use codes, grants and refresh families stay in
// the encrypted provider adapter. The enterprise directory owns only access.
export function createDirectory(db: DatabaseSync, cfg: Config) {
  db.exec(`
  CREATE TABLE iam_org(org TEXT PRIMARY KEY, enabled INTEGER NOT NULL,revision INTEGER NOT NULL) STRICT;
  CREATE TABLE iam_source(org TEXT NOT NULL REFERENCES iam_org(org),source TEXT NOT NULL,issuer TEXT NOT NULL,
    purpose TEXT NOT NULL,definition TEXT NOT NULL,PRIMARY KEY(org,source),UNIQUE(org,purpose)) STRICT;
  CREATE TABLE iam_subject(org TEXT NOT NULL,subject TEXT NOT NULL,source TEXT NOT NULL,kind TEXT NOT NULL,
    external TEXT NOT NULL,PRIMARY KEY(org,subject),UNIQUE(org,source,kind,external),
    FOREIGN KEY(org,source) REFERENCES iam_source(org,source)) STRICT;
  CREATE TABLE iam_edge(org TEXT NOT NULL,member TEXT NOT NULL,parent TEXT NOT NULL,revision INTEGER NOT NULL,
    PRIMARY KEY(org,member,parent),FOREIGN KEY(org,member) REFERENCES iam_subject(org,subject),
    FOREIGN KEY(org,parent) REFERENCES iam_subject(org,subject),CHECK(member<>parent)) STRICT;
  CREATE TABLE iam_app(org TEXT NOT NULL REFERENCES iam_org(org),app TEXT NOT NULL REFERENCES registrations(client),
    version INTEGER NOT NULL,audience TEXT NOT NULL,PRIMARY KEY(org,app),UNIQUE(org,app,version)) STRICT;
  CREATE TABLE iam_action(org TEXT NOT NULL,app TEXT NOT NULL,version INTEGER NOT NULL,action TEXT NOT NULL,
    digest TEXT NOT NULL,PRIMARY KEY(org,app,version,action),FOREIGN KEY(org,app,version) REFERENCES iam_app(org,app,version)) STRICT;
  CREATE TABLE iam_role(org TEXT NOT NULL,app TEXT NOT NULL,role TEXT NOT NULL,revision INTEGER NOT NULL,
    PRIMARY KEY(org,app,role),FOREIGN KEY(org,app) REFERENCES iam_app(org,app)) STRICT;
  CREATE TABLE iam_role_action(org TEXT NOT NULL,app TEXT NOT NULL,role TEXT NOT NULL,version INTEGER NOT NULL,
    action TEXT NOT NULL,effect TEXT NOT NULL CHECK(effect IN('allow','deny')),PRIMARY KEY(org,app,role,version,action),
    FOREIGN KEY(org,app,role) REFERENCES iam_role(org,app,role),
    FOREIGN KEY(org,app,version,action) REFERENCES iam_action(org,app,version,action)) STRICT;
  CREATE TABLE iam_assignment(org TEXT NOT NULL,app TEXT NOT NULL,grant_id TEXT NOT NULL,subject TEXT NOT NULL,
    role TEXT NOT NULL,starts INTEGER NOT NULL,ends INTEGER NOT NULL,revoked INTEGER,
    PRIMARY KEY(org,app,grant_id),CHECK(ends>starts),
    FOREIGN KEY(org,app,role) REFERENCES iam_role(org,app,role),
    FOREIGN KEY(org,subject) REFERENCES iam_subject(org,subject)) STRICT;
  CREATE INDEX iam_active ON iam_assignment(org,app,subject,revoked,starts,ends);`)
  db.prepare('INSERT INTO iam_org VALUES(?,1,1)').run(cfg.tenant)
  db.prepare('INSERT INTO iam_source VALUES(?,?,?,?,?)').run(
    cfg.tenant,
    'directory',
    cfg.federation?.issuer ?? cfg.issuer,
    cfg.federation ? 'federated' : 'local',
    sha(JSON.stringify(cfg.directory ?? null)),
  )
}

export function populateDirectory(db: DatabaseSync, cfg: Config, users: Account[]) {
  const org = cfg.tenant
  const subjects = db.prepare("INSERT INTO iam_subject VALUES(?,?,'directory',?,?)")
  for (const user of users) {
    const mapping = cfg.federation?.mappings.find((m) => m.account === user.id)
    const position = cfg.custody.some((g) => g.duty?.position === user.id)
    subjects.run(org, user.id, position ? 'position' : 'person', mapping?.sub ?? user.id)
  }
  for (const group of cfg.directory?.subjects ?? []) subjects.run(org, group.id, group.kind, group.id)
  for (const edge of cfg.directory?.edges ?? []) {
    ensure(
      edge.member !== edge.parent &&
        cfg.directory?.subjects.some((s) => s.id === edge.parent && ['group', 'department'].includes(s.kind)),
      400,
      'invalid_hierarchy',
    )
    db.prepare('INSERT INTO iam_edge VALUES(?,?,?,1)').run(org, edge.member, edge.parent)
  }
  const cycle = db
    .prepare(
      `WITH RECURSIVE reach(member,parent) AS (
    SELECT member,parent FROM iam_edge WHERE org=? UNION
    SELECT r.member,e.parent FROM reach r JOIN iam_edge e ON e.member=r.parent WHERE e.org=?
    ) SELECT 1 FROM reach WHERE member=parent LIMIT 1`,
    )
    .get(org, org)
  ensure(!cycle, 400, 'invalid_hierarchy')
  ensure(
    !cfg.directory || cfg.directory.applications.every((app) => cfg.clients.some((c) => c.id === app.appId)),
    400,
    'unknown_application',
  )
  for (const c of cfg.clients) {
    const app = cfg.directory?.applications.find((a) => a.appId === c.id)
    const version = app?.version ?? 1
    db.prepare('INSERT INTO iam_app VALUES(?,?,?,?)').run(org, c.id, version, c.resource ?? c.id)
    const addAction = db.prepare('INSERT INTO iam_action VALUES(?,?,?,?,?)')
    const addRole = db.prepare('INSERT INTO iam_role VALUES(?,?,?,1)')
    const addRule = db.prepare('INSERT INTO iam_role_action VALUES(?,?,?,?,?,?)')
    const addGrant = db.prepare('INSERT INTO iam_assignment VALUES(?,?,?,?,?,?,?,NULL)')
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
      addAction.run(org, c.id, version, code, sha(JSON.stringify([org, c.id, version, code])))
    for (const r of app?.roles ?? defaults) {
      addRole.run(org, c.id, r.id)
      for (const effect of ['allow', 'deny'] as const)
        for (const code of new Set(r[effect])) addRule.run(org, c.id, r.id, version, code, effect)
    }
    for (const g of app?.assignments ??
      defaults.map((r) => ({ id: r.id, subject: r.id, role: r.id, from: 0, until: Number.MAX_SAFE_INTEGER })))
      addGrant.run(org, c.id, g.id, g.subject, g.role, g.from, g.until)
  }
}

export function entitlements(db: DatabaseSync, org: string, app: string, subject: string) {
  const now = seconds()
  const rows = db
    .prepare(
      `WITH RECURSIVE subjects(id) AS (
      VALUES(?) UNION SELECT e.parent FROM iam_edge e JOIN subjects s ON s.id=e.member WHERE e.org=?
    ) SELECT a.starts,a.ends,r.action,r.effect FROM subjects s
      JOIN iam_assignment a ON a.org=? AND a.app=? AND a.subject=s.id
      JOIN iam_role_action r ON r.org=a.org AND r.app=a.app AND r.role=a.role
      WHERE a.revoked IS NULL AND a.ends>? ORDER BY r.action`,
    )
    .all(subject, org, org, app, now)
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
