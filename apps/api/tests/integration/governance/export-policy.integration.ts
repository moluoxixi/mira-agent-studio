import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { newSpace } from '../../../src/infrastructure/storage/examples.ts'
import {
  exportPolicyApi,
  exportCheck,
  exportDenied,
  initExportPolicy,
} from '../../../src/modules/governance/export-policy.ts'
import { latestErasure } from '../../../src/modules/recovery/recovery-ledger.ts'
import { pauseRestored } from '../../../src/infrastructure/storage/backup.ts'
import { tables } from '../../../src/infrastructure/storage/tables.ts'
import { privateScope } from '../../../src/modules/staff/staff-policy.ts'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import type { Action } from '@mira/domain/types'
import type { WorkItem } from '@mira/domain/web'

function fixture(t: TestContext) {
  const env = process.env
  process.env = {}
  t.after(() => {
    process.env = env
  })
  const store = new Store(':memory:', () => [])
  t.after(() => store.db.close())
  initExportPolicy(store.db)
  const team = newSpace('模拟团队', { id: 'admin', name: '管理员甲', role: 'owner' }, 'local', true)
  const person = { id: 'reader', name: '甲店成员', role: 'member' as const, access: '原成员标记' }
  team.members.push(
    person,
    { id: 'peer', name: '乙店成员', role: 'editor' },
    { id: 'staff', name: '模拟工号', role: 'member', digital: true },
  )
  store.write(team)
  const agent = team.agents[0].id
  const at = Date.now()
  const job: WorkItem = {
    id: 'turn',
    team: team.id,
    owner: person.id,
    by: person.name,
    agent,
    name: '模拟助手',
    icon: 0,
    v: 1,
    session: 'conversation',
    created: at,
    updated: at,
    due: at,
    status: 'done',
    attempt: 1,
    text: '测试',
    files: [{ name: '测试.txt', text: '虚构原始附件' }],
    answer: '虚构回答内容',
    history: [],
    sources: [],
    skills: [],
    via: 'web',
  }
  const restricted: WorkItem = { ...job, operation: { service: 'sample', cap: 'query', args: {} } }
  const grant = {
    op: 'save',
    person: person.id,
    agent,
    kinds: ['answer'],
    until: at + 3600000,
    reason: '虚构理由甲',
  }
  const api = (x: Action, as = 'admin') => exportPolicyApi(store, as, { team: team.id, ...x })
  return { store, team, person, agent, job, restricted, grant, api }
}

test('SEC-01 · 本人普通回答、原始附件和文稿可导出，其他成员及管理员不能借授权查看私人对话', (t) => {
  const { store, team, person, job, restricted, grant, api } = fixture(t)
  const check = exportCheck(store, team, person.id)
  for (const kind of ['answer', 'attachment', 'artifact'] as const) assert.equal(check(job, kind), '')
  assert.equal(check(restricted, 'attachment'), '')
  assert.match(check(restricted, 'answer'), /授权/)
  assert.match(check(restricted, 'artifact'), /授权/)
  assert.match(check({ ...job, team: 'other' }, 'attachment'), /查看/)
  assert.match(check({ ...job, withheld: true }, 'answer'), /查看/)
  api({ ...grant, rev: 0, person: 'admin' })
  for (const who of ['admin', 'peer', 'staff', 'removed']) {
    assert.match(exportDenied(store, team, who, job, 'answer'), /查看/)
    assert.match(exportDenied(store, team, who, restricted, 'answer'), /查看/)
  }
})

test('SEC-01 · 只授予本人、助手、类型的交集，子助手权限不会传给主助手或另一团队', (t) => {
  const { store, team, job, restricted, grant, api } = fixture(t)
  const other = structuredClone(team)
  other.id = 'other'
  store.write(other)
  const child = team.agents[1]
  team.agents[0].releases[0].config.links = [{ id: child.id, v: 1, brief: '协作' }]
  assert.match(exportDenied(store, team, job.owner, job, 'answer'), /授权/)
  const prior = api({ ...grant, rev: 0, agent: child.id })
  assert.match(exportDenied(store, team, job.owner, job, 'answer'), /授权/)
  const result = api({ ...grant, rev: prior.revision })
  assert.equal(result.rules.length, 2)
  assert.equal(exportDenied(store, team, job.owner, job, 'answer'), '')
  assert.equal(exportDenied(store, team, job.owner, restricted, 'answer'), '')
  assert.match(exportDenied(store, team, job.owner, restricted, 'artifact'), /授权/)
  assert.match(
    exportDenied(store, team, job.owner, { ...restricted, agent: team.agents[3].id }, 'answer'),
    /授权/,
  )
  assert.match(exportDenied(store, team, 'peer', { ...restricted, owner: 'peer' }, 'answer'), /授权/)
  assert.match(exportDenied(store, other, job.owner, { ...restricted, team: other.id }, 'answer'), /授权/)
  assert.deepEqual(api({ op: 'list', team: other.id }).rules, [])
})

test('SEC-01 · 工具、知识、专属和受控引用 Skill、数字员工及协作交付均需另行授权', (t) => {
  const { store, team, person, job, api, grant } = fixture(t)
  const expectControlled = (item: WorkItem) => {
    const check = exportCheck(store, team, person.id)
    assert.match(check(item, 'answer'), /授权/)
    assert.match(check(item, 'artifact'), /授权/)
  }
  expectControlled({ ...job, agent: team.agents[4].id })
  expectControlled({ ...job, origins: [{ library: 'handbook' }] })
  expectControlled({ ...job, via: 'a2a' })
  expectControlled({ ...job, collaborators: [{ name: '甲', text: '合作' }] })
  expectControlled({
    ...job,
    progress: {
      steps: [
        {
          kind: 'operation',
          status: 'done',
          id: 'step',
          label: '工具调用',
          name: '工具',
          route: 'child',
          binding: 'binding',
          args: {},
          at: job.created,
          updated: job.created,
        },
      ],
    },
  })
  const config = team.agents[0].releases[0].config
  const skill = team.skills[0]
  skill.scope = 'restricted'
  expectControlled(job)
  skill.scope = 'team'
  skill.distribution = { id: 'reference', mode: 'reference', teamName: '模拟来源', version: 1, revision: 1 }
  expectControlled(job)
  delete skill.distribution
  team.services[0].type = 'knowledge'
  config.services = [{ id: team.services[0].id, caps: team.services[0].allowed }]
  expectControlled(job)
  config.services = []
  const delivery: WorkItem = {
    ...job,
    owner: 'staff',
    via: 'staff',
    assignment: {
      caseId: 'case',
      lane: 'personal',
      by: person.id,
      rev: 1,
      access: privateScope(person),
      memories: [],
    },
  }
  expectControlled(delivery)
  assert.equal(exportDenied(store, team, person.id, delivery, 'attachment'), '')
  assert.match(exportDenied(store, team, 'peer', delivery, 'attachment'), /授权/)
  api({ ...grant, rev: 0, kinds: ['artifact'] })
  assert.equal(exportDenied(store, team, person.id, delivery, 'artifact'), '')
  assert.match(exportDenied(store, team, person.id, delivery, 'answer'), /授权/)
})

test('SEC-05 · 整体只读覆盖普通对话和单独授权，范围缩小与收回更新恢复保护记录', (t) => {
  const { store, team, job, restricted, grant, api } = fixture(t)
  const why = () => exportDenied(store, team, job.owner, restricted, 'answer')
  const epoch = () => latestErasure(store.db)
  let view = api({ ...grant, rev: 0, kinds: ['answer', 'artifact'] })
  const first = epoch()
  assert.equal(why(), '')
  view = api({ op: 'readOnly', rev: view.revision, readOnly: true, reason: '模拟停用' })
  const second = epoch()
  assert.notEqual(second, first)
  assert.match(why(), /只读.*恢复/)
  assert.match(exportDenied(store, team, job.owner, job, 'attachment'), /只读/)
  assert.match(exportDenied(store, team, 'admin', { ...job, owner: 'admin' }, 'answer'), /只读/)
  assert.throws(() => api({ ...grant, rev: 1 }), /已变更/)
  assert.equal(epoch(), second)
  view = api({ op: 'readOnly', rev: view.revision, readOnly: false, reason: '模拟恢复' })
  assert.equal(why(), '')
  view = api({ ...grant, rev: view.revision, id: view.rules[0].id })
  const third = epoch()
  assert.notEqual(third, second)
  assert.equal(view.rules.length, 1)
  assert.match(exportDenied(store, team, job.owner, restricted, 'artifact'), /授权/)
  api({ op: 'revoke', rev: view.revision, id: view.rules[0].id, reason: '范围收回' })
  assert.notEqual(epoch(), third)
  assert.match(why(), /授权/)
  assert.equal(exportDenied(store, team, job.owner, job, 'answer'), '')
  assert.deepEqual(api({ op: 'list' }).rules, [])
})

test('SEC-05 · 到期瞬间、离岗、重新加入、角色变更均需重新授权', (t) => {
  const { store, team, person, restricted, grant, api } = fixture(t)
  const why = () => exportDenied(store, team, person.id, restricted, 'answer')
  const original = Date.now
  t.after(() => {
    Date.now = original
  })
  const originalGrant = api({ ...grant, rev: 0 })
  assert.equal(why(), '')
  Date.now = () => grant.until
  assert.match(why(), /失效/)
  Date.now = original
  team.members = team.members.filter((m) => m.id !== person.id)
  store.write(team)
  assert.match(why(), /成员身份已失效/)
  assert.equal(api({ op: 'list' }).rules[0].invalid, true)
  team.members.push({ ...person, access: '重新加入' })
  store.write(team)
  assert.match(why(), /授权/)
  assert.equal(api({ op: 'list' }).rules[0].invalid, true)
  assert.throws(() => api({ ...grant, rev: 1, roster: originalGrant.roster }), /成员或助手已变更/)
  api({ ...grant, rev: 1 })
  assert.equal(why(), '')
  team.members.find((m) => m.id === person.id)!.role = 'editor'
  store.write(team)
  assert.match(why(), /授权/)
})

test('SEC-05 · 中心投影包含权限表，恢复时不丢失只读限制和成员绑定', (t) => {
  const { store, team, person, job, restricted, grant, api } = fixture(t)
  assert.ok(tables.includes('exportPolicies'))
  api({ ...grant, rev: 0 })
  const before = api({ op: 'readOnly', rev: 1, readOnly: true, reason: '核对恢复' })
  store.atomic(() => pauseRestored(store.db))
  initExportPolicy(store.db)
  assert.deepEqual(api({ op: 'list' }), before)
  assert.match(exportDenied(store, team, person.id, job, 'answer'), /只读/)
  assert.match(exportDenied(store, team, person.id, restricted, 'answer'), /只读/)
  api({ op: 'readOnly', rev: before.revision, readOnly: false, reason: '解除限制' })
  assert.equal(exportDenied(store, team, person.id, restricted, 'answer'), '')
})

test('SEC-01 · 管理接口校验团队、身份、类型、期限和原因，授权标记与原因不进入共享审计', (t) => {
  const { store, grant, api } = fixture(t)
  for (const user of ['reader', 'peer', 'staff', 'absent']) {
    assert.throws(() => api({ op: 'list' }, user))
    assert.throws(() => api({ ...grant, rev: 0 }, user))
  }
  for (const patch of [
    { person: 'staff' },
    { person: 'unknown' },
    { agent: 'unknown' },
    { kinds: ['other'] },
    { kinds: ['answer', 'answer'] },
    { kinds: [] },
    { until: Date.now() - 1 },
    { until: Date.now() + 367 * 86400000 },
    { reason: ' ' },
    { op: 'readOnly', readOnly: 'true' },
  ])
    assert.throws(() => api({ ...grant, rev: 0, ...patch }))
  assert.equal(api({ op: 'list' }).revision, 0)
  const view = api({ ...grant, rev: 0 })
  assert.doesNotMatch(JSON.stringify(view), /原成员标记|access/)
  const audit = store.db.prepare('SELECT body FROM audit').all()
  assert.match(JSON.stringify(audit), /设置下载与复制权限/)
  assert.doesNotMatch(JSON.stringify(audit), /原成员标记|虚构理由甲|虚构回答内容|虚构原始附件/)
})
