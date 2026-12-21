import type { Store } from '../../infrastructure/storage/store.ts'
import type { AgentConfig } from '@mira/contracts/agents'
import type { Member } from '@mira/contracts/identity'
import type { Service } from '@mira/contracts/mcp'
import { type Action, type Space, serving } from '@mira/domain/types'
import { environmentsOf } from '@mira/domain/execution'
import { employeeLabels } from '@mira/domain/staff'
import { boundResources, libraryGrant, libraryLevels, isLibrary, searchable } from '@mira/domain/knowledge'
import { skillMatchesAgent, skillRight } from '@mira/domain/skill-access'
import { closedPostSkill, pinHash, type ImpactPin } from '../../domain/impact-pins.ts'
import { impactCycleDays, type ImpactGrant, type ImpactRecord, type ImpactView } from '@mira/domain/impact'
import type { GrantKind } from '@mira/contracts/impact'
import { canUse, check, definition, fingerprint, ids, required, text, trialHash } from '../../domain/core.ts'
import { analysis, collectImpact, label, ownerName, type Analysis } from './impact-analysis.ts'
import { businessRule, checkTool, stopCoversPost } from '../operations/public.ts'
import { current } from '../staff/public.ts'

const day = 86400000
const interval = impactCycleDays * day
type Review = { version: string; first: number; reviewed?: number; by?: string }
type Entry = {
  row: ImpactGrant
  version: string
  staff: string
  target: string
  cap?: string
  paths: Set<string>
}
type Usage = Map<string, number>
const key = (...ids: (string | number)[]) => JSON.stringify(ids)
const minDate = (...all: (number | undefined)[]) => {
  const dates = all.filter((n): n is number => n !== undefined)
  return dates.length ? Math.min(...dates) : undefined
}
const grantId = (team: string, staff: string, kind: GrantKind, id: string, cap?: string, path?: string) =>
  fingerprint([team, staff, kind, id, cap, path])

// An employee's use of a resource is derived only from verified post work.
// A personal commission is never counted, even for an administrator.
function usage(store: Store, team: string) {
  const result: Usage = new Map()
  const save = (at: number, ...ids: (string | number)[]) => {
    const id = key(...ids)
    result.set(id, Math.max(at, result.get(id) || 0))
  }
  for (const r of store.db
    .prepare(
      `SELECT c.employee,r.at,json_extract(r.body,'$.agentId') AS agent,
      json_extract(r.body,'$.v') AS v,json_extract(r.body,'$.skills') AS skills
    FROM runs r JOIN staffCases c ON c.id=json_extract(r.body,'$.staffCase') AND c.team=r.team
    AND c.employee=json_extract(r.body,'$.user') WHERE r.team=? AND c.lane='post'
    AND json_extract(r.body,'$.status')='done' AND coalesce(json_extract(c.body,'$.trial'),0)=0`,
    )
    .iterate(team)) {
    const staff = String(r.employee),
      at = Number(r.at)
    save(at, staff, 'agent', String(r.agent), Number(r.v))
    for (const skill of JSON.parse(String(r.skills || '[]')) as string[]) save(at, staff, 'skill', skill)
  }
  for (const r of store.db
    .prepare(
      `SELECT c.employee,l.at,json_extract(l.body,'$.service') AS service,
      json_extract(l.body,'$.tool') AS tool FROM logEvents l JOIN staffCases c
      ON c.id=json_extract(l.body,'$.caseId') AND c.team=l.team AND c.employee=json_extract(l.body,'$.staff')
      WHERE l.team=? AND l.kind IN ('mcp','knowledge') AND c.lane='post'
      AND coalesce(json_extract(c.body,'$.trial'),0)=0 AND json_extract(l.body,'$.status')='done'`,
    )
    .iterate(team)) {
    save(Number(r.at), String(r.employee), 'service', String(r.service))
    save(Number(r.at), String(r.employee), 'service', String(r.service), String(r.tool))
  }
  for (const r of store.db
    .prepare(
      `SELECT at,json_extract(body,'$.owner') AS staff,
    json_extract(body,'$.service') AS service,json_extract(body,'$.tool') AS tool
    FROM operations WHERE team=? AND json_extract(body,'$.lane')='post'
    AND json_extract(body,'$.state') IN ('accepted','done')`,
    )
    .iterate(team)) {
    save(Number(r.at), String(r.staff), 'service', String(r.service), String(r.tool))
  }
  return result
}

type GrantInput = {
  kind: GrantKind
  target: string
  name: string
  purpose: string
  source: string
  stamp: unknown
  cap?: string
  owner?: string
  deadline?: number
  used?: number
  invalid?: string
  revoke?: string
  path?: string
  sourceIds?: string[]
  paths?: Set<string>
}
function inventory(store: Store, team: Space, now: number, code: string, watch: boolean) {
  const prior = new Map<string, Review>()
  for (const r of store.db.prepare('SELECT grantId,body FROM impactReviews WHERE team=?').iterate(team.id))
    prior.set(String(r.grantId), JSON.parse(String(r.body)))
  const use = watch ? usage(store, team.id) : new Map<string, number>()
  const entries: Entry[] = []
  const agents = new Map(team.agents.map((a) => [a.id, a]))
  const services = new Map(team.services.map((s) => [s.id, s]))
  const skills = new Map(team.skills.map((s) => [s.id, s]))
  const admin = team.members.find((m) => !m.digital && m.role === 'owner')
  const envs = environmentsOf(team)
  const providers = store.providers(team.id)
  const observe = store.db.prepare(`INSERT INTO impactReviews VALUES(?,?,?,?)
    ON CONFLICT(team,grantId) DO UPDATE SET at=excluded.at,body=excluded.body`)
  for (const e of team.employees || []) {
    if (code && e.code !== code) continue
    const employee = team.members.find((m) => m.digital && m.id === e.id)
    const manager = ownerName(team, e.manager)
    const direct = new Map<string, Entry>()
    const stopped = team.business?.stops.some(
      (s) => s.kind === 'team' || (s.kind === 'staff' && s.key === e.id),
    )
    const active = employee && current(e, now) && !stopped
    const add = (g: GrantInput) => {
      const id = grantId(team.id, e.id, g.kind, g.target, g.cap, g.path)
      const until = minDate(e.until, g.deadline)
      const flags: string[] = []
      const owner = g.owner ?? manager
      if (owner === '无人负责' || manager === '无人负责') flags.push('无人负责')
      if (g.invalid || !employee || e.status === 'retired') flags.push('超出职责')
      const expired = !!until && until <= now
      if (expired) flags.push('已到期')
      else if (until && until <= now + 7 * day) flags.push('即将到期')
      const state = expired
        ? '已到期'
        : g.invalid || (!active ? '岗位已停用或待核对' : e.status === 'trial' ? '仅试岗' : '已授权')
      const version = fingerprint([id, e.rev, e.manager, e.status, e.until, g.stamp, owner, state])
      const saved = prior.get(id)
      const review: Review = saved?.version === version ? saved : { version, first: now }
      if (watch && saved !== review) observe.run(team.id, id, now, JSON.stringify(review))
      if ((g.used || review.first) <= now - interval) flags.push('长期闲置')
      const next = review.reviewed ? review.reviewed + interval : undefined
      const row: ImpactGrant = {
        id,
        code: e.code,
        kind: g.kind,
        name: g.name,
        direct: !g.path,
        source: g.source,
        owner,
        purpose: g.purpose,
        until,
        used: g.used,
        reviewed: review.reviewed,
        reviewer: review.by && ownerName(team, review.by),
        next,
        due: !next || next <= now,
        state,
        flags,
        revoke: g.revoke,
        sourceIds: g.sourceIds || [],
      }
      const item = {
        row,
        version,
        staff: e.id,
        target: g.target,
        cap: g.cap,
        paths: g.paths || new Set<string>(),
      }
      entries.push(item)
      if (row.direct) direct.set(id, item)
      return id
    }
    const directId = (kind: GrantKind, target: string, cap?: string) =>
      grantId(team.id, e.id, kind, target, cap)
    const pins = e.agents.map((p) => {
      const a = agents.get(p.id),
        r = a?.releases.find((r) => r.v === p.v)
      const blocked = team.business?.stops.some((stop) => stopCoversPost(team, e.id, p.id, stop))
      const ok =
        !blocked &&
        employee &&
        a &&
        r &&
        serving(a, e.id)?.v === p.v &&
        canUse(a, employee, r) &&
        trialHash(team, r.config, p.id) === pinHash(p)
      const name = label(r?.config.name, '原助手') + ' v' + p.v
      const path = p.id + '/' + p.v
      const used = use.get(key(e.id, 'agent', p.id, p.v))
      const id = add({
        kind: 'agent',
        target: p.id,
        name,
        purpose: '执行岗位工作',
        source: '岗位档案 · 指定助手',
        stamp: [p.id, p.v, p.hash, ok],
        used,
        owner: ownerName(team, a?.owner),
        invalid: ok ? undefined : blocked ? '已紧急停用' : '版本或授权需重新核对',
        revoke: '解除该岗位的助手绑定，需重新试岗',
        paths: new Set([path]),
      })
      return { p, r, name, path, id, ok, used }
    })
    function tool(s: Service | undefined, id: string, cap: string, kind: 'business' | 'tool') {
      const c = s?.capabilities.find((c) => c.id === cap && c.kind === 'tool')
      const rule = businessRule(team, { service: id, cap })
      const eligible = pins.filter(
        ({ r, p }) =>
          r?.config.services.some((b) => b.id === id && b.caps.includes(cap)) &&
          (!rule || rule.agents.includes(p.id)),
      )
      const assigned = e.tools.find((t) => t.service === id && t.cap === cap)
      const ok =
        c &&
        s?.enabled &&
        s.allowed.includes(cap) &&
        assigned &&
        eligible.some((p) => p.ok) &&
        (rule
          ? rule.enabled && rule.people.includes(e.id) && rule.definition === definition(c)
          : eligible.some(({ p, ok }) => {
              if (!ok) return false
              // Keep the no-rule fallback (including the high-impact filter)
              // identical to the live read-only operation check.
              try {
                checkTool(team, p.id, e.id, { service: id, cap, args: {} })
                return true
              } catch {
                return false
              }
            }))
      const name = label(s?.name, '原服务') + ' · ' + label(c?.name, '原工具')
      const used = use.get(key(e.id, 'service', id, cap))
      return {
        kind,
        name,
        target: id,
        cap,
        used,
        deadline: rule?.until,
        stamp: [
          assigned,
          rule?.revision,
          rule?.enabled,
          c && definition(c),
          s?.grantsRev?.[cap],
          eligible.map((r) => r.path),
        ],
        paths: new Set(eligible.map((r) => r.path)),
        invalid: ok ? undefined : '缺少有效的助手或工具授权',
      }
    }
    for (const t of e.tools)
      add({
        ...tool(services.get(t.service), t.service, t.cap, 'tool'),
        purpose: t.field ? '在限定范围内执行操作' : '执行获准的工具操作',
        source: '岗位档案 · 指定工具',
        revoke: '收回该岗位工具，需重新试岗',
      })
    for (const r of team.business?.rules || [])
      if (r.people.includes(e.id)) {
        add({
          ...tool(services.get(r.service), r.service, r.tool, 'business'),
          purpose: { critical: '高影响操作', write: '变更业务', query: '只读查询' }[r.kind],
          source: '业务操作授权 · v' + r.revision,
          revoke: '从该操作的办理人中移除此工号',
        })
      }
    for (const s of team.services) {
      if (!isLibrary(s)) continue
      const grant = s.policy?.grants.find((g) => g.id === e.id)
      if (!grant) continue
      const paths = new Set(
        pins.filter(({ r }) => r && boundResources(r.config).some((b) => b.id === s.id)).map((p) => p.path),
      )
      const restricted = s.policy?.scope === 'team'
      add({
        kind: 'knowledge',
        target: s.id,
        name: label(s.name, '知识库'),
        source: '知识库 · 指定工号',
        purpose: libraryLevels[grant.level] + (grant.docs ? ' · 限定文档' : ''),
        used: use.get(key(e.id, 'service', s.id)),
        stamp: [s.policy?.scope, grant, s.enabled, s.allowed],
        invalid:
          !s.enabled || !s.allowed.length || !paths.size || grant.docs?.length === 0
            ? '没有可用的岗位检索路径'
            : undefined,
        paths,
        revoke: restricted
          ? grant.level === 'discover'
            ? undefined
            : '收回检索和原文权限，仅保留目录，避免继承团队检索'
          : '移除此工号的知识授权',
      })
    }
    const skillName = (s: Space['skills'][number]) =>
      admin && skillRight(s, admin, 'read')
        ? label(s.name, '团队 Skill')
        : '岗位专属 Skill · ' + fingerprint(s.id).slice(-8)
    for (const s of team.skills)
      if (s.scope === 'restricted' && s.employeeIds?.includes(e.id)) {
        const paths = new Set(
          pins
            .filter(({ r, p }) => r?.config.skills.some((b) => b.id === s.id) && skillMatchesAgent(s, p.id))
            .map((p) => p.path),
        )
        const used = Math.max(
          0,
          ...s.versions.map((v) => use.get(key(e.id, 'skill', s.name + ' v' + v.v)) || 0),
        )
        add({
          kind: 'skill',
          target: s.id,
          name: skillName(s),
          owner: ownerName(team, s.owner),
          paths,
          used: used || undefined,
          source: '专属 Skill · 指定工号',
          purpose: '仅限岗位使用',
          stamp: [s.enabled, s.agentIds, s.versions.at(-1)?.v],
          invalid: !s.enabled || !paths.size ? '未绑定有效的岗位助手' : undefined,
          revoke:
            s.employeeIds.length === 1
              ? '回收最后一个工号并停用该专属 Skill，防止扩大授权'
              : '从专属 Skill 中移除此工号',
        })
      }
    // Keep each path separate. A shared assistant may have different effective
    // capabilities for each employee and may delegate to pinned child versions.
    for (const root of pins) {
      if (!root.r) continue
      function walk(id: string, c: AgentConfig, path: string, source: string, depth: number) {
        const inherited = (input: GrantInput, links: string[] = []) => {
          const sources = [root.id, ...links].filter((id) => direct.has(id))
          for (const source of sources) direct.get(source)!.paths.add(root.path)
          add({
            ...input,
            path,
            sourceIds: sources,
            invalid: input.invalid || (!root.ok ? '助手需重新授权' : undefined),
            stamp: [root.p.hash, input.stamp],
            paths: new Set([root.path]),
          })
        }
        const env = envs.find((t) => t.id === (c.environment || 'standard'))
        const model = providers.find((p) => p.id === c.model)
        const egress = team.egress?.rules.find(
          (r) => r.target === c.model && (r.all || r.agents.includes(id)),
        )
        inherited({
          kind: 'model',
          target: c.model,
          name: label(model?.name, '原模型'),
          source,
          purpose: '生成岗位答复',
          used: root.used,
          stamp: [team.modelStamps?.[c.model], egress?.revision],
          deadline: egress?.until,
          invalid:
            !model?.ready ||
            !team.models.includes(c.model) ||
            (model.provider !== 'local' && !egress?.enabled)
              ? '模型未获授权'
              : undefined,
        })
        inherited({
          kind: 'environment',
          target: env?.id || 'standard',
          name: label(env?.name, '运行环境'),
          source,
          purpose: '运行已绑定版本',
          used: root.used,
          stamp: env?.revision,
          invalid: !env?.enabled ? '环境不可用' : undefined,
        })
        for (const binding of boundResources(c)) {
          const s = services.get(binding.id)
          if (s && isLibrary(s)) {
            if (!employee) continue
            const grant = libraryGrant(s, employee)
            if (grant.level === 'none') continue
            const explicit = directId('knowledge', s.id)
            inherited(
              {
                kind: 'knowledge',
                target: s.id,
                name: label(s.name, '知识库'),
                source: source + (direct.has(explicit) ? ' · 指定工号' : ' · 团队范围'),
                purpose: searchable(grant.level) ? '按获准范围检索' : '仅目录',
                used: use.get(key(e.id, 'service', s.id)),
                stamp: [s.policy?.scope, grant, s.enabled],
                invalid:
                  !searchable(grant.level) || !s.enabled || grant.docs?.length === 0
                    ? '不具备检索条件'
                    : undefined,
              },
              [explicit],
            )
            continue
          }
          for (const cap of binding.caps) {
            const c = s?.capabilities.find((c) => c.id === cap)
            if (c?.kind === 'tool') {
              const t = tool(s, binding.id, cap, 'tool')
              if (!direct.has(directId('tool', binding.id, cap))) continue
              const rule = businessRule(team, { service: binding.id, cap })
              inherited(
                {
                  ...t,
                  source,
                  purpose: '通过助手办理',
                  invalid:
                    t.invalid || (rule && !rule.agents.includes(id) ? '助手不在操作授权范围' : undefined),
                },
                [directId('tool', binding.id, cap), directId('business', binding.id, cap)],
              )
            } else
              inherited({
                kind: 'resource',
                target: binding.id,
                cap,
                source,
                name: label(s?.name, '原服务') + ' · ' + label(c?.name, '只读资料'),
                purpose: '读取助手绑定资料',
                stamp: [s?.grantsRev?.[cap], s?.document?.version, c && definition(c)],
                used: use.get(key(e.id, 'service', binding.id, cap)),
                invalid: !c || !s?.enabled || !s.allowed.includes(cap) ? '服务已停用或撤权' : undefined,
              })
          }
        }
        for (const b of c.skills) {
          const s = skills.get(b.id)
          if (!s || s.scope === 'personal' || closedPostSkill(s) || !skillMatchesAgent(s, id)) continue
          if (s.employeeIds?.length && (!s.employeeIds.includes(e.id) || !e.agents.some((p) => p.id === id)))
            continue
          if (
            depth &&
            s.scope === 'restricted' &&
            !root.r?.config.skills.some((v) => v.id === b.id && v.v === b.v)
          )
            continue
          inherited(
            {
              kind: 'skill',
              target: s.id,
              source,
              name: skillName(s) + ' v' + b.v,
              owner: ownerName(team, s.owner),
              purpose: '助手执行时使用',
              used: use.get(key(e.id, 'skill', s.name + ' v' + b.v)),
              stamp: [b.v, s.enabled, s.scope, s.owner],
              invalid: !s.enabled || !s.versions.some((v) => v.v === b.v) ? 'Skill 不可用' : undefined,
            },
            [directId('skill', s.id)],
          )
        }
        if (depth >= 2) return
        for (const link of c.links || []) {
          const a = agents.get(link.id),
            release = a?.releases.find((r) => r.v === link.v)
          const external = team.directory?.find((d) => d.id === link.id && d.v === link.v)
          const name = label(release?.config.name || external?.name, '协作助手') + ' v' + link.v
          inherited({
            kind: 'peer',
            target: link.id,
            name,
            source,
            purpose: '协作办理',
            stamp: link.v,
            used: use.get(key(e.id, 'agent', link.id, link.v)),
            invalid:
              !external && (!a || !employee || !canUse(a, employee) || a.live !== link.v)
                ? '协作授权已失效'
                : undefined,
          })
          if (release)
            walk(
              link.id,
              release.config,
              path + '/' + link.id + '/' + link.v,
              source + ' → ' + name,
              depth + 1,
            )
        }
      }
      walk(root.p.id, root.r.config, root.path, root.name, 0)
    }
  }
  return entries
}

export function dueCount(store: Store, team: Space) {
  if (!team.employees?.length) return 0
  return inventory(store, team, Date.now(), '', false).filter((e) => e.row.due).length
}

function removeGrant(team: Space, g: Entry, changed: Set<string>) {
  const e = required(team.employees?.find((e) => e.id === g.staff))
  const { target, cap } = g
  switch (g.row.kind) {
    case 'agent':
      e.agents = e.agents.filter((p) => p.id !== target)
      changed.add(e.id)
      break
    case 'tool':
      e.tools = e.tools.filter((t) => t.service !== target || t.cap !== cap)
      changed.add(e.id)
      break
    case 'business': {
      const settings = required(team.business)
      const rule = required(settings.rules.find((r) => r.service === target && r.tool === cap))
      rule.people = rule.people.filter((id) => id !== e.id)
      if (rule.scopes) delete rule.scopes[e.id]
      // No change to another identity's approval proof when only one person
      // leaves. The live people list is checked again before every operation.
      settings.revision++
      if (!rule.people.length) {
        rule.enabled = false
        rule.revision = settings.revision
      }
      break
    }
    case 'knowledge': {
      const s = required(team.services.find((s) => s.id === target))
      const p = required(s.policy)
      p.grants = p.grants.filter((v) => v.id !== e.id)
      // Removing a specific grant from a team-wide library would silently
      // restore search. Keep an explicit catalogue-only ceiling instead.
      if (p.scope === 'team') p.grants.push({ id: e.id, level: 'discover' })
      p.revision++
      break
    }
    case 'skill': {
      const s = required(team.skills.find((s) => s.id === target))
      s.employeeIds = required(s.employeeIds).filter((id) => id !== e.id)
      // No employee selector means unrestricted post use. A last removal
      // must never convert an employee-only Skill into an Agent-wide grant.
      if (!s.employeeIds.length) s.enabled = false
      break
    }
    default:
      check(false, '请在直接授权中选择要收回的来源')
  }
}

// Only called for a pure subset removal, before other changes are allowed.
// A shared library's policy revision and a Skill's employee selector appear
// in the global digest. Record the new digest for unchanged principals only.
// An already-stale release is never refreshed. The signed trial, original
// hash, confirmed scopes, employee revision and job assignments stay intact.
function carryUnchanged(before: Space, team: Space, entries: Entry[]) {
  const affected = new Set(
    entries.filter((g) => g.row.kind === 'skill' || g.row.kind === 'knowledge').map((g) => g.staff),
  )
  if (!affected.size) return
  const cache = new Map<string, { old: string; next: string }>()
  for (const e of team.employees || []) {
    if (affected.has(e.id)) continue
    for (const p of e.agents as ImpactPin[]) {
      const k = key(p.id, p.v)
      if (!cache.has(k)) {
        const r = before.agents.find((a) => a.id === p.id)?.releases.find((r) => r.v === p.v)
        if (!r) continue
        cache.set(k, { old: trialHash(before, r.config, p.id), next: trialHash(team, r.config, p.id) })
      }
      const { old, next } = cache.get(k)!
      if (old !== next && pinHash(p) === old) p.equivalentHash = next
    }
  }
}

function viewOf(store: Store, t: Space, me: Member, code: string, now: number) {
  const entries = inventory(store, t, now, code, true)
  const stamp = fingerprint([
    t.id,
    me.id,
    me.access,
    code,
    entries.map((e) => [e.row.id, e.version, e.row.reviewed, e.row.due, e.row.flags, e.row.used]),
  ])
  return { stamp, entries }
}

function history(store: Store, t: Space, code: string, before?: number) {
  return store.db
    .prepare(
      `SELECT body FROM impactEvents WHERE team=? AND at<?
    AND (?='' OR EXISTS (SELECT 1 FROM json_each(impactEvents.body,'$.codes') WHERE value=?))
    ORDER BY at DESC,rowid DESC LIMIT 50`,
    )
    .all(t.id, before || Number.MAX_SAFE_INTEGER, code, code)
    .map((r) => JSON.parse(String(r.body)) as ImpactRecord)
}

export function accessApi(
  store: Store,
  t: Space,
  me: Member,
  x: Action,
  save: (r: Analysis) => void,
): ImpactView {
  const now = Date.now()
  const code = text(x.code ?? '', 24, 0).toUpperCase()
  check(!code || t.employees?.some((e) => e.code === code), '未找到本团队工号', 404)
  let view = viewOf(store, t, me, code, now)
  if (x.op === 'review' || x.op === 'revoke') {
    check(x.stamp === view.stamp, '权限清单或复核状态已变更，请刷新后重新选择', 409)
    const selected = ids(x.ids, 100)
    check(selected.length, '请先勾选要处理的授权')
    const entries = view.entries.filter((e) => selected.includes(e.row.id))
    check(entries.length === selected.length, '选择包含无效或不属于当前范围的授权', 409)
    if (x.op === 'review') {
      const report = analysis('批量复核权限')
      const update = store.db.prepare('UPDATE impactReviews SET at=?,body=? WHERE team=? AND grantId=?')
      for (const g of entries) {
        const { row } = g
        report.codes.add(row.code)
        report.changes.push({
          target: row.code + ' · ' + row.name + ' · ' + row.source,
          before: row.state + ' · ' + (row.due ? '待复核' : '已复核'),
          after: '保留原权限，' + impactCycleDays + ' 天后复核',
        })
        const prior = JSON.parse(
          String(
            required(
              store.db.prepare('SELECT body FROM impactReviews WHERE team=? AND grantId=?').get(t.id, row.id),
            ).body,
          ),
        ) as Review
        update.run(now, JSON.stringify({ ...prior, reviewed: now, by: me.id }), t.id, row.id)
      }
      save(report)
    } else {
      check(
        entries.every((g) => g.row.direct && g.row.revoke),
        '只可回收明确选择的直接授权，请先定位来源',
      )
      const previous = structuredClone(t),
        staff = new Set<string>(),
        changed = new Set<string>()
      const resources = new Map<string, Set<string>>()
      const changes = entries.map((g) => {
        staff.add(g.staff)
        const paths = resources.get(g.staff) || new Set<string>()
        for (const path of g.paths) paths.add(path)
        resources.set(g.staff, paths)
        removeGrant(t, g, changed)
        const lastSkill = g.row.kind === 'skill' && closedPostSkill(t.skills.find((s) => s.id === g.target))
        const after = lastSkill ? '回收最后一个工号并停用该专属 Skill，防止扩大授权' : required(g.row.revoke)
        return {
          target: g.row.code + ' · ' + g.row.name + ' · ' + g.row.source,
          before: g.row.state + ' · ' + g.row.purpose,
          after,
        }
      })
      for (const e of t.employees || [])
        if (changed.has(e.id)) {
          // Preserve unrelated grants and require fresh evidence for the
          // reduced set of capabilities. Never rewrite the old trial proof.
          e.sealedThrough = e.rev++
          delete e.trial
          e.activated = false
          if (e.status === 'active') e.status = 'trial'
        }
      carryUnchanged(previous, t, entries)
      store.write(t)
      const report = collectImpact(store, previous, t, x, {
        employees: staff,
        resources,
        changes,
        tokens: entries.map((g) => g.version),
        whole: changed,
      })
      save(report)
      const clear = store.db.prepare('DELETE FROM impactReviews WHERE team=? AND grantId=?')
      for (const g of view.entries)
        if (selected.includes(g.row.id) || g.row.sourceIds.some((id) => selected.includes(id)))
          clear.run(t.id, g.row.id)
    }
    view = viewOf(store, t, me, code, now)
  }
  const employees = (t.employees || []).map((e) => ({
    code: e.code,
    name: label(e.name, '数字员工'),
    owner: ownerName(t, e.manager),
    status: employeeLabels[e.status],
  }))
  return {
    employees,
    stamp: view.stamp,
    grants: view.entries.map((e) => e.row),
    records: history(store, t, code),
  }
}
