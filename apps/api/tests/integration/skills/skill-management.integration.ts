import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { AppError } from '../../../src/domain/core.ts'
import { saveProfile, staffStamp } from '../../../src/modules/staff/staff-policy.ts'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { skillTokens } from '@mira/domain/agent-capacity'
import { readSkillFiles } from '../../../src/modules/skills/package-files.ts'
import { skillRight } from '@mira/domain/skill-access'
import type { Action } from '@mira/domain/types'
import type { Role } from '@mira/contracts/identity'

const denied = (e: unknown) => e instanceof AppError && e.status === 403

function fixture(t: TestContext) {
  const db = new Store(':memory:', () => [
    { id: 'local', name: 'test', provider: 'local', ready: true, context: 8192 },
  ])
  t.after(() => db.db.close())
  const admin = db.onboard().user
  const base = db.state(admin).team
  const [a, b] = base.agents
  const act = (input: Action, who = admin) => db.execute(who, { ...input, team: base.id })!
  const invite = (role: Role, who = db.onboard().user) => {
    db.execute(who, { op: 'team.join', code: act({ op: 'invite', role }) })
    return who
  }
  const state = (who = admin) => db.state(who, base.id)
  const skill = (who = admin) => state(who).team.skills.find((s) => s.slug === draft.slug)
  const draft = {
    op: 'skill.save',
    name: '采购核对',
    slug: 'purchase-check',
    scope: 'restricted',
    agentIds: [a.id],
    description: '样例标记-说明',
    content: '样例标记-正文',
    files: [{ name: 'references/样例标记.md', text: '样例标记-附录' }],
  }
  return { db, admin, base, a, b, act, invite, state, skill, draft }
}

test('工作台只取 Skill 目录，按版本读取正文、脚本和二进制，并重新校验授权', (t) => {
  const { db, base, act, invite, draft, skill } = fixture(t)
  const reader = invite('editor')
  const grants = { read: [reader], bind: [reader] }
  const packageFiles = [
    { name: 'scripts/check.py', text: 'print("查看采购")' },
    { name: 'assets/item.bin', encoding: 'base64', data: 'AP8=' },
  ]
  const id = act({ ...draft, grants, packageFiles })
  const second = { ...draft, grants, id, v: 1, content: '第二版正文', packageFiles: [] }
  act(second)
  const compact = () => db.state(reader, base.id, true).team.skills.find((x) => x.id === id)!
  const index = compact()
  assert.deepEqual(
    index.versions.map((v) => v.deferred?.inputTokens),
    skill()?.versions.map(skillTokens),
  )
  assert.doesNotMatch(JSON.stringify(index), /样例标记-正文|第二版正文|附录|check.py|\.md|\.bin|checksum/)
  const load = (v: number, op = 'version') => readSkillFiles(db, reader, { team: base.id, op, id, v })
  assert.deepEqual(load(1, 'access'), {
    packageFiles: [],
    access: { edit: false, grant: false, export: false },
  })
  assert.equal(load(1).version?.content, draft.content)
  assert.deepEqual(load(1).version?.files, draft.files)
  assert.deepEqual(load(1).packageFiles, packageFiles)
  assert.equal(load(2).version?.content, second.content)
  assert.deepEqual(load(2).packageFiles, [])
  assert.throws(() => load(1, 'export'), denied)
  act({ ...second, v: 2, grants: { bind: [reader] }, confirmAccess: true })
  assert.equal(compact().versions[0].deferred, undefined)
  assert.throws(() => load(1), denied)
  assert.throws(() => load(2), denied)
  assert.throws(() => load(1, 'access'), denied)
})

test('专属范围只接受团队内的 Agent、数字成员和有效的真人授权', (t) => {
  const { db, admin, base, a, act, invite, skill, draft } = fixture(t)
  const user = invite('member')
  const editor = invite('editor')
  const { team, me } = db.space(admin, base.id)
  const employee = saveProfile(
    team,
    me,
    {
      op: 'profile',
      name: '小采',
      manager: admin,
      department: '采购',
      title: '核价员',
      duties: '核价',
      agents: [a.id],
      stamp: staffStamp(team),
    },
    db.providers(base.id),
  )
  db.write(team)
  for (const invalid of [
    { scope: 'other' },
    { scope: 'team' },
    { scope: 'personal' },
    { agentIds: [], employeeIds: [] },
    { agentIds: [a.id, a.id] },
    { agentIds: ['unknown'] },
    { employeeIds: [editor] },
    { employeeIds: [employee.code] },
    { employeeIds: null },
    { grants: [] },
    { grants: { manage: [editor] } },
    { grants: { read: editor } },
    { grants: { read: [employee.id] } },
    { grants: { bind: [user] } },
    { grants: { publish: ['unknown'] } },
    ...['edit', 'export', 'grant'].map((key) => ({ grants: { [key]: [editor] } })),
  ])
    assert.throws(() => act({ ...draft, ...invalid }), AppError)
  assert.equal(skill(), undefined)
  act({ ...draft, employeeIds: [employee.id], grants: { read: [editor], export: [editor] } })
  assert.deepEqual(skill()?.agentIds, [a.id])
  assert.deepEqual(skill()?.employeeIds, [employee.id])
  assert.ok(
    skillRight(
      skill(editor)!,
      team.members.find((m) => m.id === editor)!,
      'export',
    ),
  )
})

test('只有绑定权或发布权时每一版都只投影元数据，移除阅读权立即收回历史原文', (t) => {
  const { admin, act, invite, state, skill, draft } = fixture(t)
  const owner = invite('editor')
  const binder = invite('editor')
  const publisher = invite('publisher')
  const grants = { bind: [binder], publish: [publisher] }
  const id = act({ ...draft, grants: { ...grants, read: [binder] } }, owner)
  assert.equal(skill(admin), undefined)
  assert.equal(skill(binder)?.versions[0].files?.[0].text, draft.files[0].text)
  const next = { ...draft, id, v: 1, content: '样例标记-新版', grants, confirmAccess: true }
  assert.throws(() => act(next), denied)
  act(next, owner)
  assert.deepEqual(skill(binder)?.grants, { bind: [binder] })
  assert.deepEqual(skill(publisher)?.grants, { publish: [publisher] })
  for (const who of [binder, publisher]) {
    const versions = skill(who)!.versions
    assert.deepEqual(
      versions.map((v) => v.v),
      [1, 2],
    )
    for (const v of versions) {
      assert.equal(v.content, '')
      assert.equal(v.description, '')
      assert.ok(!('files' in v || 'origin' in v || 'checksum' in v))
    }
    assert.doesNotMatch(JSON.stringify(state(who)), /样例标记/)
    assert.throws(() => act({ ...next, v: 2, grants: { read: [who] } }, who), denied)
  }
  assert.deepEqual(
    skill(owner)?.versions.map((v) => v.content),
    [draft.content, next.content],
  )
  act({ ...next, v: 2, grants: {} }, owner)
  assert.equal(skill(binder), undefined)
  assert.equal(skill(publisher), undefined)
})

test('编辑和转授权分开校验，变更须确认，授权管理人不可顺带修改正文或附件', (t) => {
  const { a, b, act, invite, skill, draft } = fixture(t)
  const editor = invite('editor')
  const manager = invite('editor')
  const grants = { read: [editor, manager], edit: [editor], grant: [manager] }
  const id = act({ ...draft, grants })
  const update = { ...draft, grants, id, v: 1, agentIds: [a.id, b.id] }
  assert.throws(() => act(update), /确认/)
  assert.throws(() => act({ ...draft, id, v: 1, grants: {} }), /确认/)
  assert.throws(() => act({ ...update, confirmAccess: 'true' }, manager), /确认/)
  const confirmed = { ...update, confirmAccess: true }
  assert.throws(() => act(confirmed, editor), denied)
  assert.throws(
    () => act({ ...confirmed, content: '改写', grants: { ...grants, edit: [manager] } }, manager),
    denied,
  )
  assert.throws(() => act({ ...confirmed, files: [] }, manager), denied)
  assert.equal(skill()?.versions.length, 1)
  act(confirmed, manager)
  assert.throws(() => act(confirmed), /新版本/)
  act({ ...update, v: 2, agentIds: [b.id, a.id], content: '新步骤' }, editor)
  assert.equal(skill()?.versions[2].content, '新步骤')
  const toggle = { op: 'skill.toggle', id, v: 3 }
  assert.throws(() => act(toggle, editor), denied)
  act(toggle, manager)
  assert.equal(skill()?.enabled, false)
})

test('个人草稿仅本人可确认共享，转为团队范围后清除专属权限', (t) => {
  const { act, invite, skill, draft } = fixture(t)
  const owner = invite('editor')
  const id = act({ ...draft, agentIds: undefined, scope: 'personal' }, owner)
  const share = { ...draft, id, v: 1, confirmAccess: true }
  assert.throws(() => act(share), denied)
  const team = { ...share, agentIds: undefined, scope: 'team' }
  assert.throws(() => act(team), denied)
  assert.equal(skill(), undefined)
  assert.throws(() => act({ ...share, confirmAccess: false }, owner), /确认/)
  act({ ...share, grants: { read: [invite('editor')] } }, owner)
  assert.equal(skill(), undefined)
  act({ ...team, v: 2 }, owner)
  assert.equal(skill()?.scope, 'team')
  assert.ok(!skill()?.grants && !skill()?.agentIds && !skill()?.employeeIds)
  assert.throws(() => act({ ...team, v: 3, scope: 'personal' }, owner), /转为个人/)
})

test('移除、降级后再加入或恢复编辑者不会恢复旧授权，其他成员不受影响', (t) => {
  const { act, invite, skill, draft } = fixture(t)
  const removed = invite('publisher')
  const demoted = invite('editor')
  const other = invite('editor')
  const both = [removed, demoted]
  act({
    ...draft,
    grants: { read: [...both, other], edit: both, bind: both, publish: both, grant: both, export: both },
  })
  act({ op: 'member.remove', id: removed })
  invite('publisher', removed)
  act({ op: 'member.update', role: 'member', id: demoted })
  act({ op: 'member.update', role: 'editor', id: demoted })
  assert.equal(skill(removed), undefined)
  assert.equal(skill(demoted), undefined)
  assert.deepEqual(skill()?.grants, { read: [other] })
  assert.equal(skill(other)?.versions[0].content, draft.content)
})

test('移除负责人不让管理员或重入者接管专属原文，保留已有管理授权，无人管理时停用', (t) => {
  const { act, invite, skill, draft } = fixture(t)
  const owner = invite('editor')
  const manager = invite('editor')
  const reader = invite('editor')
  const grants = { read: [manager, reader], grant: [manager] }
  const id = act({ ...draft, grants }, owner)
  act({ op: 'member.remove', id: owner })
  invite('editor', owner)
  assert.equal(skill(), undefined)
  assert.equal(skill(owner), undefined)
  assert.ok(skill(manager)?.enabled)
  act({ ...draft, id, v: 1, confirmAccess: true, grants: { ...grants, bind: [reader] } }, manager)
  act({ op: 'member.remove', id: manager })
  assert.equal(skill(reader)?.enabled, false)
  assert.throws(() => act({ op: 'skill.toggle', id, v: 2 }, owner), denied)
})

test('绑定者可提审，发布另需团队角色和 Skill 发布权，撤权后不能恢复历史绑定', (t) => {
  const { a, act, invite, state, draft } = fixture(t)
  const owner = invite('editor')
  const binder = invite('editor')
  const publisher = invite('publisher')
  const id = act({ ...draft, grants: { bind: [binder], publish: [publisher] } }, owner)
  const config = { ...a.draft, skills: [{ id, v: 1 }] }
  act({ op: 'agent.save', id: a.id, rev: a.rev, config }, binder)
  const release = { id: a.id, rev: a.rev + 1, audience: 'team', note: '' }
  assert.throws(() => act({ op: 'agent.publish', ...release }, owner), denied)
  const review = act({ op: 'agent.review', ...release }, binder)
  const approve = { op: 'review.decide', id: review, status: 'approved' }
  assert.throws(() => act(approve), denied)
  act(approve, publisher)
  const current = () => state().team.agents.find((item) => item.id === a.id)!
  const live = current().live
  assert.equal(live, a.releases.length + 1)
  const restore = { op: 'agent.restoreDraft', id: a.id, v: live, rev: current().rev }
  assert.throws(() => act(restore, publisher), denied)
  act({ ...restore, v: 1 }, binder)
  act({ ...draft, id, v: 1, grants: { publish: [publisher] }, confirmAccess: true }, owner)
  const before = current()
  assert.throws(() => act({ ...restore, rev: before.rev }, binder), denied)
  assert.deepEqual(current(), before)
  assert.doesNotMatch(JSON.stringify(state(publisher)), /样例标记/)
})
