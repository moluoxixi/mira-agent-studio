import type { Member } from '@mira/contracts/identity'
import type { SkillDraft, SkillDraftSummary } from '@mira/contracts/skills'
import { isEditor, last, type Action, type Space } from '@mira/domain/types'
import { skillRight } from '@mira/domain/skill-access'
import { skillFilesIssue } from '@mira/domain/skill-files'
import { importSkill } from '@mira/domain/skill'
import { allow, check, credential, required, text, uid } from '../../domain/core.ts'
import type { Store } from '../../infrastructure/storage/store.ts'
import { parseSkillDocuments } from './package-files.ts'

function canContinue(team: Space, me: Member, source?: string) {
  if (!source) return true
  const skill = team.skills.find((s) => s.id === source)
  return !!skill && skillRight(skill, me, 'read') && skillRight(skill, me, 'edit')
}
function read(store: Store, team: Space, me: Member, id: string): SkillDraft {
  const row = required(
    store.db.prepare('SELECT body FROM skillDrafts WHERE id=? AND team=? AND user=?').get(id, team.id, me.id),
    '未找到你的草稿，请重新打开',
  )
  const data = JSON.parse(String(row.body)) as SkillDraft
  allow(canContinue(team, me, data.source), '已无权编辑此技能')
  return data
}
function discard(store: Store, team: Space, me: Member, id: string, at: unknown) {
  check(Number.isSafeInteger(at), '请重新打开草稿')
  const changed = store.db
    .prepare('DELETE FROM skillDrafts WHERE id=? AND team=? AND user=? AND at=?')
    .run(id, team.id, me.id, Number(at))
  check(changed.changes === 1, '草稿已变更，请刷新后重新核对', 409)
}
export function consumeSkillDraft(store: Store, team: Space, me: Member, input: Action) {
  // In the publication transaction. Any validation error or storage failure
  // rolls the draft back alongside the attempted version.
  const prior = read(store, team, me, text(input.draftId))
  check(prior.source === input.id && prior.base === input.v, '草稿与待发布的技能版本不一致', 409)
  discard(store, team, me, prior.id, input.draftAt)
}

export function skillDrafts(store: Store, user: string, input: Action) {
  return store.atomic(() => {
    const { team, me } = store.space(user, input.team)
    allow(isEditor(me.role) && !me.digital)
    const { db } = store
    if (input.op === 'list') {
      const drafts = db
        .prepare('SELECT summary FROM skillDrafts WHERE team=? AND user=? ORDER BY at DESC')
        .all(team.id, user)
        .map((r) => JSON.parse(String(r.summary)) as SkillDraftSummary)
        .filter((d) => canContinue(team, me, d.source))
      return { drafts }
    }
    if (input.op === 'open') return { draft: read(store, team, me, text(input.id)) }
    if (input.op === 'discard') {
      discard(store, team, me, text(input.id), input.at)
      return { discarded: true }
    }
    check(input.op === 'save', '不支持的草稿操作')
    const prev = input.id !== undefined ? read(store, team, me, text(input.id)) : undefined
    const source = input.source !== undefined ? text(input.source) : undefined
    allow(canContinue(team, me, source), '请先取得技能编辑权限')
    const skill = source ? required(team.skills.find((s) => s.id === source)) : undefined
    if (prev)
      check(
        prev.source === source && prev.at === input.at && prev.base === input.base,
        '草稿已变更，请重新打开后核对',
        409,
      )
    else {
      check(input.at === undefined, '请重新打开草稿', 409)
      const used = db
        .prepare('SELECT COUNT(*) AS n FROM skillDrafts WHERE team=? AND user=?')
        .get(team.id, user)
      check(Number(used?.n) < 64, '个人草稿已达 64 份，请先整理')
    }
    const name = text(input.name, 40),
      slug = text(input.slug, 64)
    check(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug), '请使用英文小写字母、数字或单连字符作为目录标识')
    if (skill) {
      check(last(skill.versions).v === input.base, '原技能有新版本，请核对差异后基于最新版编辑', 409)
      check(skill.slug === slug && skill.name === name, '草稿不能更改已发布的名称或标识')
    } else check(input.base === undefined, '新草稿不能关联其他版本')
    const { manifest } = input
    check(
      typeof manifest === 'string' && Buffer.byteLength(manifest) <= 65536 && !manifest.includes('\0'),
      'SKILL.md 需为 64 KB 内的文本',
    )
    check(!credential.test(name + ' ' + slug + ' ' + manifest), '草稿疑似含有访问凭据，请移除后重试')
    const files = parseSkillDocuments(input.files)
    const issue = skillFilesIssue(files)
    check(!issue, issue)
    let description = ''
    try {
      description = importSkill(manifest).description
    } catch {
      /* A draft may have incomplete frontmatter. */
    }
    const at = Math.max(Date.now(), (prev?.at || 0) + 1),
      id = prev?.id || uid()
    const summary: SkillDraftSummary = {
      id,
      name,
      slug,
      at,
      description,
      ...(source ? { source, base: input.base } : {}),
    }
    const body = JSON.stringify({ ...summary, manifest, files })
    if (prev) {
      const result = db
        .prepare('UPDATE skillDrafts SET at=?,summary=?,body=? WHERE id=? AND team=? AND user=? AND at=?')
        .run(at, JSON.stringify(summary), body, id, team.id, user, prev.at)
      check(result.changes === 1, '草稿已变更，请重新打开', 409)
    } else
      db.prepare('INSERT INTO skillDrafts (id,team,user,source,at,summary,body) VALUES (?,?,?,?,?,?,?)').run(
        id,
        team.id,
        user,
        source ?? null,
        at,
        JSON.stringify(summary),
        body,
      )
    return { summary }
  })
}
