import type { DatabaseSync } from 'node:sqlite'
import type { Store } from '../../infrastructure/storage/store.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Service } from '@mira/contracts/mcp'
import type { LibraryShare } from '@mira/contracts/knowledge'
import { boundResources, isLibrary, libraryGrant, providerProfile } from '@mira/domain/knowledge'
import { allow, check, ids, list, required, text } from '../../domain/core.ts'

// This is a derived, connection-local index. A restore, a follower applying a
// commit or a rolled-back command cannot leave a separate source of truth.
export function initLibraryRegistry(db: DatabaseSync) {
  const select = (team: string, body: string) => `SELECT ${team},j.value->>'$.id'
    FROM json_each(${body},'$.services') j WHERE j.value->>'$.type' IN ('knowledge','ragflow','external')
    AND j.value->>'$.policy.link' IS NULL AND coalesce(j.value->>'$.policy.retired',0)=0`
  db.exec(`
    CREATE TEMP TABLE IF NOT EXISTS miraLibraryRoots(team TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(team,id));
    DELETE FROM miraLibraryRoots;
    INSERT INTO miraLibraryRoots SELECT p.id,j.value->>'$.id'
      FROM spaces p,json_each(p.body,'$.services') j
      WHERE j.value->>'$.type' IN ('knowledge','ragflow','external') AND j.value->>'$.policy.link' IS NULL
      AND coalesce(j.value->>'$.policy.retired',0)=0;
    CREATE TEMP TRIGGER IF NOT EXISTS library_root_insert AFTER INSERT ON main.spaces BEGIN
      INSERT INTO miraLibraryRoots ${select('NEW.id', 'NEW.body')};
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS library_root_update AFTER UPDATE ON main.spaces BEGIN
      DELETE FROM miraLibraryRoots WHERE team=OLD.id;
      INSERT INTO miraLibraryRoots ${select('NEW.id', 'NEW.body')};
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS library_root_delete AFTER DELETE ON main.spaces BEGIN
      DELETE FROM miraLibraryRoots WHERE team=OLD.id;
    END;`)
}
const roots = (db: DatabaseSync) =>
  db.prepare('SELECT team,id FROM miraLibraryRoots ORDER BY team,id').all() as { team: string; id: string }[]
const spaceRow = (db: DatabaseSync, id: string) =>
  JSON.parse(
    String(required(db.prepare('SELECT body FROM spaces WHERE id=?').get(id), '团队不存在').body),
  ) as Space
function rootLibrary(db: DatabaseSync, row: { team: string; id: string }) {
  return required(
    spaceRow(db, row.team).services.find(
      (s) => s.id === row.id && isLibrary(s) && !s.policy?.retired && !s.policy?.link,
    ),
    '知识库已发生变化',
  )
}

export function requireEmptyLibrary(store: Store, user: string) {
  check(!store.enterprise, '请在「知识库」中接入企业已登记的来源。', 409)
  allow(store.registry.operator(user), '仅平台管理员可以接入全平台知识库')
  check(
    !roots(store.db).length,
    '整套 Mira 只使用一个知识库。请由平台管理员授权现有内容或核对后切换来源。',
    409,
  )
}

export function platformLibraryState(store: Store, user: string, team: Space) {
  const rows = roots(store.db)
  const admin = store.registry.operator(user)
  return {
    state: rows.length > 1 ? 'conflict' : rows.length ? 'active' : 'empty',
    canManage:
      admin &&
      team.members.some((m) => m.id === user && m.role === 'owner') &&
      (!rows.length || rows.some((r) => r.team === team.id)),
    ...(admin && rows.length
      ? {
          home: rows.length === 1 ? rows[0].team : undefined,
          ...(rows.length > 1
            ? { choices: rows.map((r) => ({ ...r, name: rootLibrary(store.db, r).name })) }
            : {}),
        }
      : {}),
  } as const
}

function currentLink(store: Store, team: Space) {
  return team.services.some((s) => {
    if (!isLibrary(s) || !s.policy?.link || s.policy.retired) return false
    const row = store.db
      .prepare("SELECT json_extract(body,'$.revoked') AS revoked FROM policyLinks WHERE id=? AND recipient=?")
      .get(s.policy.link, team.id)
    return !row?.revoked
  })
}

// No document bodies, endpoint credentials or grants are stored in the
// receiving space. The projection is rebuilt from the active owner on each read.
export function bindPlatformLibrary(store: Store, team: Space) {
  const rows = roots(store.db)
  if (rows.length !== 1) {
    if (rows.length > 1) for (const s of team.services) if (isLibrary(s)) s.conflict = true
    return
  }
  const row = rows[0]
  if (
    row.team === team.id ||
    currentLink(store, team) ||
    team.services.some((s) => isLibrary(s) && !s.policy?.link && !s.policy?.retired)
  )
    return
  const source = rootLibrary(store.db, row)
  if (!source.policy || !source.enabled) return
  const grant = source.policy.shares?.find((g) => g.team === team.id)
  if (!grant) return
  if (
    (source.type === 'ragflow' || source.type === 'external') &&
    !store.registry.get(row.team, source.source)
  )
    return
  const grants = grant.members.flatMap((saved) => {
    const member = team.members.find((m) => m.id === saved.id && m.access === saved.access)
    return member ? [{ id: member.id, level: grant.level, docs: grant.docs }] : []
  })
  if (!grants.length) return
  for (const local of team.services) if (local.policy?.link) local.conflict = true
  const { shares: _shares, ...policy } = source.policy
  team.services.push({
    ...source,
    copies: undefined,
    homeTeam: row.team,
    policy: { ...policy, scope: 'selected', grants },
  })
}

export function storedServices(team: Space) {
  return team.services.filter((s) => !s.homeTeam).map(({ conflict: _, ...s }) => s)
}
export function requireLibraryAdmin(store: Store, team: Space, user: string, id: string) {
  const s = required(team.services.find((s) => s.id === id && isLibrary(s)))
  const me = required(team.members.find((m) => m.id === user))
  allow(
    !s.homeTeam &&
      !s.conflict &&
      !s.policy?.retired &&
      !s.policy?.link &&
      store.registry.operator(user) &&
      me.role === 'owner' &&
      !me.digital,
    '仅平台管理员可以在管理团队中更改来源和跨团队授权',
  )
  return s
}

export function referenceCounts(space: Space, id: string) {
  const agents = space.agents.filter((a) =>
    [a.draft, ...a.releases.filter((r) => r.v === a.live || a.pilot?.v === r.v).map((r) => r.config)].some(
      (c) => boundResources(c).some((b) => b.id === id),
    ),
  )
  return {
    agents: agents.map((a) => ({ id: a.id, name: a.draft.name })),
    employees:
      space.employees
        ?.filter((e) => e.agents?.some((a) => agents.some((t) => t.id === a.id)))
        .map((e) => e.name) || [],
  }
}
export function libraryAudience(store: Store, team: Space, user: string, id: string) {
  const s = requireLibraryAdmin(store, team, user, id)
  const grants = s.policy?.shares || []
  const teams = store.db
    .prepare('SELECT body FROM spaces WHERE id<>? ORDER BY rowid')
    .all(team.id)
    .flatMap((row) => {
      const target = JSON.parse(String(row.body)) as Space
      if (currentLink(store, target)) return []
      const grant = grants.find((g) => g.team === target.id)
      const members = target.members.map((m) => ({
        id: m.id,
        name: m.name,
        digital: m.digital,
        role: m.role,
      }))
      const assigned =
        grant?.members
          .filter((g) => target.members.some((m) => m.id === g.id && m.access === g.access))
          .map((g) => g.id) || []
      return [
        {
          team: target.id,
          name: target.name,
          members,
          assigned,
          level: grant?.level,
          docs: grant?.docs,
          ...referenceCounts(target, id),
        },
      ]
    })
  return { teams, ...referenceCounts(team, id) }
}

function wholeNotice(s: Service, me: Member, x: Action) {
  if (providerProfile(s).access !== 'whole') return
  check(
    x.wholeConfirmed === true,
    '此来源无法限制单份文档。请明确确认选中的人员可以检索整库，包括今后新增的内容。',
  )
  required(s.policy).wholeConfirmed = { at: Date.now(), by: me.id, source: s.source }
}

export function changeShares(store: Store, team: Space, me: Member, x: Action) {
  const s = requireLibraryAdmin(store, team, me.id, x.id)
  const policy = required(s.policy, '请先明确指定知识库管理人员')
  check(s.at === x.at && policy.revision === x.revision, '资料或授权刚刚发生变化，请重新打开', 409)
  const right = libraryGrant(s, me)
  allow(
    providerProfile(s).access === 'whole' || (right.level === 'read' && !right.docs),
    '需要完整的资料管理权限',
  )
  const shares: LibraryShare[] = list(
    x.shares,
    (g) => {
      const target = spaceRow(store.db, text(g.team))
      allow(target.id !== team.id && !currentLink(store, target), '团队已通过原库联验获得授权，不能重复授权')
      const members = ids(g.members, 1000).map((id) => {
        const m = required(
          target.members.find((m) => m.id === id),
          '成员已离开团队，请刷新',
        )
        return { id: m.id, access: m.access }
      })
      const docs = g.docs ? ids(g.docs, 200) : undefined
      check(members.length && ['read', 'search'].includes(g.level), '请明确选择获准成员和访问级别')
      if (docs)
        check(
          docs.length && docs.every((id) => s.documents?.some((d) => d.id === id && !d.archivedAt)),
          '只能指定本库的有效文档',
        )
      if (providerProfile(s).access === 'whole')
        check(!docs && g.level === 'search', '此来源只支持整库检索，不能授予文档级访问')
      return { team: target.id, members, level: g.level, docs }
    },
    200,
  )
  check(new Set(shares.map((g) => g.team)).size === shares.length, '请合并同一团队的授权')
  if (shares.length) wholeNotice(s, me, x)
  const touched = new Set([...(policy.shares || []), ...shares].map((g) => g.team))
  policy.shares = shares
  policy.revision++
  for (const id of touched)
    store.audit(id, {
      at: Date.now(),
      by: me.name,
      action: '更改平台知识库授权',
      target: '本团队',
      detail: '重新核对知识库可用范围',
    })
  return {
    action: '更新跨团队授权',
    target: s.name,
    detail: shares.length + ' 个团队 · ' + shares.reduce((n, g) => n + g.members.length, 0) + ' 位成员',
    result: s.id,
  }
}

export function requireWholeScope(store: Store, team: Space, me: Member, x: Action) {
  const s = required(team.services.find((s) => s.id === x.id && isLibrary(s)))
  if (providerProfile(s).access !== 'whole') return
  requireLibraryAdmin(store, team, me.id, x.id)
  check(
    x.scope === 'selected' &&
      Array.isArray(x.grants) &&
      x.grants.every((g) => g && !g.docs && (g.level !== 'read' || (s.type === 'ragflow' && g.id === me.id))),
    '该来源不能隔离单份文档，只能按人员明确授予整库检索',
  )
  s.policy ??= { scope: 'selected', grants: [], revision: 0 }
  if (x.grants.some((g: { level: string }) => g.level !== 'discover')) wholeNotice(s, me, x)
}

// Migration keeps the original bytes and releases. Retired ids cannot be
// redirected to a different source by an old release or an active conversation.
export function resolveLibraryConflict(store: Store, team: Space, me: Member, x: Action) {
  const rows = roots(store.db)
  allow(
    store.registry.operator(me.id) &&
      me.role === 'owner' &&
      rows.some((r) => r.id === x.id && r.team === team.id),
  )
  check(
    rows.length > 1 && x.confirmed === true && JSON.stringify(x.roots) === JSON.stringify(rows),
    '请重新确认全平台来源及影响范围',
    409,
  )
  for (const r of rows) {
    if (r.team === team.id && r.id === x.id) continue
    const home = spaceRow(store.db, r.team)
    const s = required(home.services.find((k) => k.id === r.id))
    s.enabled = false
    s.policy = { ...(s.policy || { scope: 'selected', grants: [], revision: 0 }), retired: true }
    s.at = Math.max(s.at + 1, Date.now())
    store.write(home)
    store.audit(home.id, {
      at: Date.now(),
      by: me.name,
      action: '封存旧知识库',
      target: s.name,
      detail: '保留历史资料，不再检索',
    })
  }
  return x.id
}
