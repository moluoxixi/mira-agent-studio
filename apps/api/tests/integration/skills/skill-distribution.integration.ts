import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { AppError, trialHash } from '../../../src/domain/core.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { saveBusinessSettings } from '../../../src/modules/operations/business-policy.ts'
import { Program } from '../../../src/modules/operations/program.ts'
import { registerCapabilities } from '../../../src/modules/agents/capabilities.ts'
import { standardEnvironment, type Progress } from '@mira/domain/execution'
import { catalogRows, sourceForInstall } from '../../../src/modules/catalog/catalog.ts'
import { distributedSkillVersion as resolveReference } from '../../../src/domain/skill-distribution-reference.ts'
import {
  distributedSkillVersion,
  skillDistributionApi,
  protectDistributedSteps,
} from '../../../src/modules/skills/skill-distribution.ts'
import { skillRight } from '@mira/domain/skill-access'
import { emptyConfig, type Action } from '@mira/domain/types'
import type { Role } from '@mira/contracts/identity'
import type { DistributionMode } from '@mira/contracts/skills'

const denied = (e: unknown) => e instanceof AppError && e.status === 403
const providers = () => [
  { id: 'local', name: '隔离测试', provider: 'local' as const, ready: true, context: 8192 },
]

function fixture(t: TestContext, disk = false) {
  const folder = disk ? mkdtempSync(join(tmpdir(), 'mira-skill-distribution-')) : ''
  if (folder) t.diagnostic('本次测试专属目录 ' + folder)
  const file = folder ? join(folder, 'skills.sqlite') : ':memory:'
  let db = new Store(file, providers)
  db.telemetry = undefined
  t.after(() => {
    db.db.close()
    if (folder) {
      assert.ok(folder.startsWith(join(tmpdir(), 'mira-skill-distribution-')))
      assert.ok(readdirSync(folder).every((path) => /^skills\.sqlite(-wal|-shm)?$/.test(path)))
      rmSync(folder, { recursive: true })
    }
  })
  function restart() {
    db.db.close()
    db = new Store(file, providers)
    db.telemetry = undefined
  }
  function group(name: string, seeded = false) {
    const { user } = db.onboard()
    const team = db.profile(user).teams[seeded ? 0 : 1].id
    const current = db.space(user, team).team
    current.name = name
    current.members[0].name = name + '本地经办私名'
    db.write(current)
    function act(input: Action, who = user) {
      return db.execute(who, { ...input, team }) as string
    }
    function api(input: Action, who = user) {
      return skillDistributionApi(db, who, { ...input, team })
    }
    function entry(id: string) {
      const row = api({ op: 'list' }).entries.find((d) => d.id === id)
      assert.ok(row)
      return row
    }
    function doAction(id: string, op: string, options: Record<string, unknown> = {}, who = user) {
      return api({ id, rev: entry(id).rev, version: entry(id).version, op, confirm: true, ...options }, who)
    }
    function catalog() {
      const current = db.space(user, team)
      return catalogRows(db, current.team, current.me)
    }
    function request(listing: string, version = 1, mode: DistributionMode = 'reference', owner = user) {
      return api({ op: 'request', listing, mode, version, purpose: '团队作业', owner }).id!
    }
    function invite(role: Role, who = db.onboard().user) {
      act({ op: 'team.join', code: act({ op: 'invite', role }) }, who)
      return who
    }
    const space = () => db.space(user, team).team
    return { user, team, act, api, entry, doAction, request, catalog, invite, space }
  }
  const origin = group('来源组', true),
    a = group('甲组'),
    b = group('乙组')
  const draft = {
    op: 'skill.save',
    name: '采购检查',
    scope: 'team',
    slug: 'purchase',
    description: '内部说明_仅审批后交付',
    content: '操作标记_版本一',
    files: [{ name: 'references/私人材料.txt', text: '附件标记_个人委托' }],
  }
  const source = origin.act(draft)
  const publish = (version = 1, extra: Record<string, unknown> = {}) => {
    const listing = origin.act({
      op: 'catalog.submit',
      kind: 'skill',
      source,
      version,
      audience: 'public',
      delivery: 'request',
      note: '内部审核标记',
      summary: '统一核对采购交付',
      ...extra,
    })
    origin.act({ op: 'catalog.decide', id: listing, status: 'approved', reason: '内部处理标记' })
    return listing
  }
  function receive(listing: string, mode: DistributionMode = 'reference', version = 1, recipient = a) {
    const id = recipient.request(listing, version, mode)
    origin.doAction(id, 'approve')
    const local = recipient.doAction(id, 'install', { slug: 'received-' + mode }).local!
    return { id, local }
  }
  return {
    get db() {
      return db
    },
    origin,
    a,
    b,
    source,
    draft,
    publish,
    receive,
    restart,
  }
}

test('SEC-18 · 同版两队申请，未批不可安装，目录与分发记录不跨团队泄露正文、私件、经办身份或同批名单', async (t) => {
  const { db, origin, a, b, source, publish, draft } = fixture(t)
  const id = publish(1, { audience: 'selected', targets: [a.team, b.team] })
  const hidden =
    /操作标记|内部说明|附件标记|私人材料|内部审核标记|内部处理标记|来源组本地经办私名|甲组本地经办私名/
  const listed = b.catalog()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].description, '统一核对采购交付')
  assert.doesNotMatch(JSON.stringify(listed), hidden)
  assert.ok(!JSON.stringify(listed).includes(a.team) && !JSON.stringify(listed).includes(origin.user))
  assert.equal(origin.catalog()[0].body, draft.content)
  assert.doesNotMatch(
    String(db.db.prepare('SELECT body FROM catalog WHERE id=?').get(id)?.body),
    /操作标记|附件标记/,
  )
  const ra = a.request(id),
    rb = b.request(id)
  assert.throws(() => a.request(id), /已有申请/)
  assert.throws(() => a.doAction(ra, 'install'), denied)
  assert.throws(() => b.api({ op: 'approve', id: ra, rev: 1, confirm: true }), denied)
  assert.throws(() => a.doAction(ra, 'approve'), denied)
  assert.throws(() => origin.doAction(ra, 'approve', { confirm: false }), /确认/)
  origin.doAction(ra, 'approve')
  origin.doAction(rb, 'reject', { note: '内部处理标记' })
  assert.equal(b.entry(rb).state, 'rejected')
  assert.doesNotMatch(JSON.stringify(b.api({ op: 'list' })), hidden)
  assert.throws(() => b.doAction(rb, 'install'), denied)
  for (const group of [a, b]) {
    assert.throws(() => group.act({ op: 'catalog.install', id, scope: 'team' }), denied)
    const { team, me } = db.space(group.user, group.team)
    assert.throws(() => sourceForInstall(db, team, me, id), denied)
  }
  assert.throws(() => a.doAction(ra, 'install', { version: 2 }), /确认/)
  const local = a.doAction(ra, 'install', { mode: 'copy', content: '篡改', files: draft.files }).local!
  assert.notEqual(local, source)
  assert.throws(() => a.doAction(ra, 'install'), denied)
  const skill = a.space().skills.find((s) => s.id === local)!
  assert.equal(skill.distribution?.mode, 'reference')
  const me = db.space(a.user, a.team).me
  for (const action of ['read', 'export', 'grant', 'edit'] as const) assert.ok(!skillRight(skill, me, action))
  assert.ok(skillRight(skill, me, 'bind'))
  assert.throws(() => a.act({ ...draft, id: local, v: 1 }), denied)
  assert.throws(() => a.act({ op: 'skill.toggle', id: local, v: 1 }), denied)
  assert.throws(
    () => a.act({ op: 'catalog.submit', kind: 'skill', source: local, version: 1, audience: 'public' }),
    denied,
  )
  assert.equal(b.space().skills.length, 0)
  assert.equal(a.space().services.length, 0)
  const config = {
    ...emptyConfig('local'),
    name: '流程助手',
    prompt: '依照授权检查',
    skills: [{ id: local, v: 1 }],
  }
  const service = origin.space().services.find((s) => s.capabilities.some((cap) => cap.kind === 'tool'))!
  assert.ok(service.allowed.length)
  assert.throws(
    () =>
      a.act({
        op: 'agent.save',
        config: { ...config, services: [{ id: service.id, caps: service.allowed }] },
      }),
    /MCP/,
  )
  const agent = a.act({ op: 'agent.save', config })
  a.act({ op: 'agent.publish', id: agent, rev: 1, audience: 'team', note: '' })
  const inputs: string[] = []
  const rt = new Runtime(db, async ({ system, emit }) => {
    inputs.push(system)
    emit('已办理')
    return { text: '已办理', tokens: 1 }
  })
  const q = { team: a.team, id: agent, mode: 'live' as const, rev: 1, text: '核对' }
  await rt.run(a.user, q, new AbortController().signal, () => {})
  assert.equal(inputs.length, 1)
  assert.match(inputs[0], /操作标记_版本一/)
  assert.doesNotMatch(inputs[0], /附件标记|私人材料|篡改|经办私名/)
  assert.throws(
    () => rt.resolve(a.user, { ...q, operation: { service: service.id, cap: service.allowed[0], args: {} } }),
    AppError,
  )
  assert.equal(inputs.length, 1)
  for (const group of [a, b]) {
    const serialized = JSON.stringify(db.state(group.user, group.team))
    assert.doesNotMatch(serialized, /操作标记|内部说明|附件标记|私人材料|来源组本地经办私名/)
    assert.doesNotMatch(
      String(db.db.prepare('SELECT body FROM spaces WHERE id=?').get(group.team)?.body),
      /操作标记|内部说明|附件标记|私人材料/,
    )
  }
})

test('轻量解析器与分发入口共用运行时绑定，数据库快照和客户端回传的同名对象无法重放授权', (t) => {
  const { db, a, publish, receive, draft } = fixture(t)
  const { local } = receive(publish())
  const skill = a.space().skills.find((s) => s.id === local)!
  const v = skill.versions[0]
  assert.equal(resolveReference, distributedSkillVersion)
  assert.equal(resolveReference(skill, v).content, draft.content)
  assert.equal(v.content, '')
  const state = JSON.parse(JSON.stringify(db.state(a.user, a.team))).team.skills[0]
  const snapshot = JSON.parse(String(db.db.prepare('SELECT body FROM spaces WHERE id=?').get(a.team)?.body))
  for (const unbound of [state, snapshot.skills[0], { ...skill }]) {
    assert.equal(unbound.id, local)
    assert.throws(() => resolveReference(unbound, { ...v, content: '伪造正文' }), denied)
  }
  assert.throws(() => resolveReference(skill, { ...v, v: 2 }), denied)
  const ordinary = { ...skill, distribution: undefined }
  assert.equal(resolveReference(ordinary, v), v)
})

test('受控升级须重新申请和确认，原有助手仍固定旧版；按团队撤回同时阻止旧运行和新安装，解除限制不复活', (t) => {
  const { db, origin, a, b, draft, source, publish, receive } = fixture(t)
  const initial = publish()
  const first = receive(initial)
  const pending = b.request(initial, 1, 'copy')
  origin.doAction(pending, 'approve')
  const local = () => a.space().skills.find((s) => s.id === first.local)!
  const old = local()
  const config = {
    ...emptyConfig('local'),
    name: '核对助手',
    prompt: '核对',
    skills: [{ id: first.local, v: 1 }],
  }
  const agent = a.act({ op: 'agent.save', config })
  a.act({ op: 'agent.publish', id: agent, rev: 1, audience: 'team', note: '' })
  const runtime = new Runtime(db, async () => {
    throw Error('不得访问真实模型')
  })
  const q = { team: a.team, id: agent, text: '核对', rev: 1, mode: 'live' as const }
  const run = () => runtime.resolve(a.user, q).deps.skills[0].content
  const hash = trialHash(a.space(), config, agent)
  assert.equal(run(), draft.content)
  origin.act({ ...draft, id: source, v: 1, content: '操作标记_版本二' })
  const next = publish(2)
  assert.equal(b.entry(pending).state, 'expired')
  assert.throws(() => b.doAction(pending, 'install'), denied)
  assert.throws(() => a.request(initial), denied)
  assert.equal(run(), draft.content)
  const second = a.request(next, 2)
  assert.equal(origin.entry(second).upgrade, 1)
  origin.doAction(second, 'approve')
  assert.throws(() => a.doAction(second, 'install', { confirm: false }), /确认/)
  assert.throws(
    () => a.act({ op: 'agent.save', config: { ...config, skills: [{ id: first.local, v: 2 }] } }),
    /版本/,
  )
  assert.deepEqual(
    local().versions.map((v) => v.v),
    [1],
  )
  const upgraded = a.doAction(second, 'install')
  assert.equal(upgraded.local, first.local)
  assert.deepEqual(
    local().versions.map((v) => v.v),
    [1, 2],
  )
  assert.equal(run(), draft.content)
  assert.equal(trialHash(a.space(), config, agent), hash)
  const fresh = local()
  assert.equal(distributedSkillVersion(fresh, fresh.versions[1]).content, '操作标记_版本二')
  const newConfig = { ...config, skills: [{ id: first.local, v: 2 }] }
  a.act({ op: 'agent.save', id: agent, rev: 1, config: newConfig })
  assert.equal(
    runtime.resolve(a.user, { ...q, mode: 'draft', rev: 2 }).deps.skills[0].content,
    '操作标记_版本二',
  )
  assert.equal(run(), draft.content)
  const other = receive(next, 'reference', 2, b)
  const outstanding = a.request(next, 2, 'copy')
  origin.doAction(outstanding, 'approve')
  origin.doAction(first.id, 'revoke', { note: '授权到期' })
  for (const id of [first.id, second, outstanding]) assert.equal(a.entry(id).state, 'revoked')
  assert.equal(a.catalog().length, 0)
  assert.equal(a.space().skills.length, 0)
  assert.throws(() => a.doAction(outstanding, 'install'), denied)
  assert.throws(() => a.request(next, 2), denied)
  assert.throws(run, /Skill/)
  assert.throws(() => distributedSkillVersion(old, old.versions[0]), denied)
  assert.notEqual(trialHash(a.space(), config, agent), hash)
  assert.ok(b.space().skills.some((s) => s.id === other.local))
  origin.doAction(first.id, 'reopen', { note: '已重新核验' })
  assert.throws(run, /Skill/)
  assert.ok(a.request(next, 2))
  origin.act({ op: 'catalog.decide', id: next, status: 'removed' })
  assert.equal(b.space().skills.length, 0)
  assert.throws(() => b.request(next, 2), denied)
  assert.equal(b.entry(other.id).state, 'revoked')
})

test('独立副本跨重启保留去向，撤回不远程删除，本团队停用并回执、退回补充、双方复核均留痕', (t) => {
  const f = fixture(t, true)
  const { origin, a, b, draft, publish, receive } = f
  const listed = publish()
  const { id, local } = receive(listed, 'copy')
  const proxy = receive(listed)
  const before = a.entry(id)
  assert.equal(before.owner, a.user)
  assert.equal(before.ownerName, '甲组本地经办私名')
  assert.equal(origin.entry(id).teamId, a.team)
  assert.equal(origin.entry(id).owner, undefined)
  assert.equal(origin.entry(id).local, undefined)
  const skill = () => a.space().skills.find((s) => s.id === local)!
  assert.equal(skill().versions[0].content, draft.content)
  assert.deepEqual(skill().versions[0].files, [])
  assert.equal(skill().distribution?.mode, 'copy')
  assert.throws(
    () => a.act({ op: 'catalog.submit', kind: 'skill', source: local, version: 1, audience: 'public' }),
    denied,
  )
  assert.doesNotMatch(JSON.stringify(skill()), /私人材料|附件标记|来源组本地经办私名/)
  f.restart()
  const restored = a.space().skills.find((s) => s.id === proxy.local)!
  assert.equal(distributedSkillVersion(restored, restored.versions[0]).content, draft.content)
  origin.act({ op: 'catalog.decide', id: listed, status: 'removed' })
  f.restart()
  assert.equal(a.entry(id).followUp, 'needed')
  assert.ok(skill().enabled)
  assert.equal(
    a.space().skills.some((s) => s.id === proxy.local),
    false,
  )
  assert.throws(
    () => a.api({ op: 'report', id, rev: before.rev, outcome: 'deleted', confirm: true, note: '旧记录' }),
    /更新/,
  )
  assert.throws(() => origin.doAction(id, 'report', { outcome: 'deleted', note: '不在本地' }), denied)
  assert.throws(() => b.api({ op: 'report', id, rev: a.entry(id).rev }), denied)
  assert.throws(() => a.doAction(id, 'report', { outcome: 'deleted', note: '' }), /字符/)
  assert.ok(skill().enabled)
  a.doAction(id, 'report', { outcome: 'disabled', note: '本地外发核对记录' })
  assert.equal(skill().enabled, false)
  const receipt = origin.entry(id).receipt
  assert.ok(receipt)
  assert.equal(origin.entry(id).followUp, 'reported')
  assert.doesNotMatch(JSON.stringify(origin.entry(id)), /本地外发核对记录|甲组本地经办私名|操作标记/)
  assert.throws(() => a.doAction(id, 'close', { note: '越权' }), denied)
  origin.doAction(id, 'return', { note: '需核对清理记录' })
  assert.equal(a.entry(id).followUp, 'needed')
  a.doAction(id, 'report', { outcome: 'deleted', note: '已逐项核对导出件' })
  assert.notEqual(origin.entry(id).receipt, receipt)
  origin.doAction(id, 'close', { note: '已核实回执编号' })
  f.restart()
  for (const party of [origin, a]) {
    const record = party.entry(id)
    assert.equal(record.followUp, 'closed')
    assert.equal(record.outcome, 'deleted')
    assert.equal(record.events.filter((e) => e.action.includes('提交副本')).length, 2)
    assert.deepEqual(
      record.events.filter((e) => e.receipt).map((e) => e.receipt),
      [receipt, record.receipt],
    )
    assert.equal(record.events.filter((e) => e.action.includes('结案')).length, 1)
  }
  assert.throws(() => origin.doAction(id, 'close', { note: '重复结案' }), /核对/)
  assert.equal(skill().versions[0].content, draft.content)
  assert.equal(skill().distribution?.retired, true)
  const owner = a.space().members.find((m) => m.id === a.user)!
  assert.equal(skillRight(skill(), owner, 'read'), true)
  for (const action of ['bind', 'publish', 'export', 'grant', 'edit'] as const)
    assert.equal(skillRight(skill(), owner, action), false)
})

test('管理资格、双人审核、离岗移交和申请撤销按真实成员校验，禁止自批、冒名或提交过期记录', (t) => {
  const { db, origin, a, b, publish } = fixture(t)
  const req = publish()
  const editor = a.invite('editor'),
    member = a.invite('member'),
    manager = a.invite('publisher')
  for (const user of [editor, member, b.user]) assert.throws(() => a.api({ op: 'list' }, user), denied)
  assert.throws(() => a.request(req, 1, 'reference', editor), denied)
  assert.throws(() => a.request(req, 1, 'reference', origin.user), denied)
  const id = a.request(req, 1, 'reference', manager)
  origin.invite('publisher', a.user)
  const current = origin.space()
  current.requireReview = true
  db.write(current)
  assert.throws(() => origin.doAction(id, 'approve', {}, a.user), denied)
  assert.throws(() => origin.doAction(id, 'approve', {}, origin.invite('editor')), denied)
  origin.doAction(id, 'approve')
  assert.throws(() => a.doAction(id, 'install', {}, editor), denied)
  const local = a.doAction(id, 'install').local!
  assert.equal(a.space().skills[0].owner, manager)
  a.act({ op: 'member.remove', id: manager })
  a.invite('publisher', manager)
  assert.equal(a.entry(id).needsOwner, true)
  assert.equal(a.space().skills.length, 0)
  assert.throws(() => a.doAction(id, 'transfer', { owner: member }), denied)
  a.doAction(id, 'transfer', { owner: a.user })
  assert.equal(a.space().skills[0].id, local)
  assert.equal(a.space().skills[0].owner, a.user)
  const pending = b.request(req)
  b.doAction(pending, 'cancel')
  assert.throws(() => origin.doAction(pending, 'approve'), /已处理/)
  assert.equal(origin.entry(pending).state, 'cancelled')
})

test('仅团队 Skill 可分发，禁带连接信息、身份或私件，旧附件中的凭据也在读取和运行时复核', (t) => {
  const { db, origin, a, draft, source, publish, receive } = fixture(t)
  const personal = origin.act({ ...draft, scope: 'personal', slug: 'personal' })
  const restricted = origin.act({
    ...draft,
    scope: 'restricted',
    slug: 'exclusive',
    agentIds: [origin.space().agents[0].id],
  })
  for (const id of [personal, restricted]) assert.throws(() => publish(1, { source: id }), /共享/)
  assert.throws(() => publish(1, { summary: 'token: synthetic' }), /凭据/)
  const unsafe = [
    'password: 本地测试',
    '使用 https://service.invalid/business 连接',
    '本地文件 /Users/tester/private.txt',
    '原团队身份 ' + origin.user,
    '由' + origin.space().members[0].name + '代办',
    '使用来源业务连接 ' + origin.space().services[0].id,
  ]
  for (const [i, content] of unsafe.entries()) {
    const id = origin.act({ ...draft, slug: 'private-' + i, content })
    assert.throws(() => publish(1, { source: id }), /凭据|人员标识/)
  }
  const approved = publish()
  const { local } = receive(approved)
  const old = a.space().skills.find((s) => s.id === local)!
  // Simulate a pre-validation legacy revision at the trusted storage boundary.
  const stored = origin.space()
  const skill = stored.skills.find((s) => s.id === source)!
  skill.versions[0].files = [{ name: 'references/private.txt', text: 'api_key=synthetic-example-value' }]
  db.write(stored)
  assert.throws(() => distributedSkillVersion(old, old.versions[0]), /凭据/)
  assert.equal(a.space().skills.length, 0)
  assert.equal(a.catalog().length, 0)
  assert.throws(() => a.request(approved, 1, 'copy'), /凭据/)
  assert.throws(() => publish(), /凭据/)
})

test('收窄名单、停用再启用及专属化都不能恢复历史引用或待审批请求', (t) => {
  const { origin, a, b, draft, source, receive, publish } = fixture(t)
  const first = publish()
  const keep = receive(first)
  const removed = receive(first, 'reference', 1, b)
  const copy = receive(first, 'copy', 1, b)
  origin.act({ ...draft, id: source, v: 1, content: '第二版' })
  const next = publish(2, { audience: 'selected', targets: [a.team] })
  assert.equal(a.entry(keep.id).state, 'installed')
  assert.equal(b.entry(removed.id).state, 'revoked')
  assert.equal(b.entry(copy.id).followUp, 'needed')
  assert.ok(!b.space().skills.find((s) => s.id === removed.local))
  assert.throws(() => b.request(next, 2), denied)
  const pending = a.request(next, 2)
  origin.act({ op: 'skill.toggle', id: source, v: 2 })
  origin.act({ op: 'skill.toggle', id: source, v: 2 })
  assert.equal(a.entry(pending).state, 'revoked')
  assert.equal(a.entry(keep.id).state, 'revoked')
  assert.equal(a.space().skills.length, 0)
  const third = publish(2)
  receive(third, 'reference', 2)
  origin.act({
    ...draft,
    id: source,
    v: 2,
    scope: 'restricted',
    agentIds: [origin.space().agents[0].id],
    confirmAccess: true,
  })
  assert.equal(a.space().skills.length, 0)
  assert.equal(origin.catalog().length, 0)
  assert.doesNotMatch(JSON.stringify(origin.api({ op: 'list' })), /采购检查|操作标记|附件标记/)
})

test('来源或接收方紧急停用即时阻断存量引用和新交付，恢复后仍须遵守明确撤回的名单', (t) => {
  const { db, origin, a, publish, receive, source } = fixture(t)
  const listed = publish()
  const { id, local } = receive(listed)
  const copy = a.request(listed, 1, 'copy')
  origin.doAction(copy, 'approve')
  const reference = a.space().skills.find((s) => s.id === local)!
  const read = () => distributedSkillVersion(reference, reference.versions[0])
  const toggle = (party: typeof origin, key: string, op: 'stop' | 'resume') => {
    const { team, me } = db.space(party.user, party.team)
    saveBusinessSettings(db, team, me, {
      op,
      key,
      kind: key === team.id ? 'team' : 'share',
      rev: team.business?.revision || 0,
      reason: '隔离核验',
    })
  }
  for (const [party, key] of [
    [origin, source],
    [a, local],
    [origin, origin.team],
    [a, a.team],
  ] as const) {
    toggle(party, key, 'stop')
    assert.throws(read, denied)
    assert.equal(a.entry(id).unavailable, true)
    if (party === origin) assert.equal(a.catalog().length, 0)
    assert.throws(() => a.doAction(copy, 'install', { slug: 'received-copy' }), denied)
    assert.equal(a.entry(copy).state, 'approved')
    toggle(party, key, 'resume')
    assert.match(read().content, /操作标记_版本一/)
  }
  toggle(origin, source, 'stop')
  origin.doAction(id, 'revoke', { note: '终止本次分发' })
  toggle(origin, source, 'resume')
  assert.throws(read, denied)
  assert.equal(a.entry(copy).state, 'revoked')
  assert.throws(() => a.request(listed), denied)
})

test('自主模式调用受控引用只写步骤编号，重建任务进度时按实时授权重新取得正文', async (t) => {
  const { db, origin, a, publish, receive } = fixture(t)
  const { id, local } = receive(publish())
  const agent = a.act({
    op: 'agent.save',
    config: {
      ...emptyConfig('local'),
      name: '自主核对',
      prompt: '核对任务',
      execution: 'auto',
      skills: [{ id: local, v: 1 }],
    },
  })
  const runtime = new Runtime(db, async () => {
    throw new Error('无需访问模型')
  })
  const q = { team: a.team, id: agent, mode: 'draft' as const, rev: 1, text: '核对' }
  const saved: string[] = []
  function setup(progress: Progress) {
    const { team, deps } = runtime.resolve(a.user, q)
    const program = new Program({
      route: 'root',
      origins: [],
      team: a.space,
      check: () => {
        runtime.resolve(a.user, q)
      },
      onStep() {},
      journal: {
        progress,
        async save() {
          saved.push(JSON.stringify(progress))
        },
      },
    })
    registerCapabilities({
      program,
      team,
      store: db,
      deps,
      mode: 'auto',
      actor: db.identity(a.user, a.team),
      profile: standardEnvironment,
      run: {
        id: 'local-task',
        user: a.user,
        by: '本地',
        agentId: agent,
        agent: '自主核对',
        at: Date.now(),
        v: null,
        rev: 1,
        model: 'local',
        skills: [],
        mcp: [],
        ms: 0,
        tokens: 0,
        status: 'running',
      },
      operation: undefined,
      trial: true,
      signal: new AbortController().signal,
      message: '核对',
      step() {},
    })
    assert.equal(protectDistributedSteps(program, team, deps.skills), true)
    return program
  }
  const live = setup({ steps: [] })
  await live.request({ action: 'call', id: 'S1', args: {} })
  assert.match(live.conversation('核对', []).text, /操作标记_版本一/)
  assert.ok(saved.length >= 2)
  assert.doesNotMatch(saved.join(''), /操作标记|附件标记|内部说明/)
  const persisted = saved.at(-1)!
  assert.equal(JSON.parse(persisted).steps[0].status, 'done')
  const resumed = setup(JSON.parse(persisted))
  assert.match(resumed.conversation('继续核对', []).text, /操作标记_版本一/)
  assert.doesNotMatch(JSON.stringify(resumed.progress), /操作标记/)
  origin.doAction(id, 'revoke', { note: '结束授权' })
  assert.throws(() => setup(JSON.parse(persisted)), /Skill/)
})

test('定向批准只允许指定团队有管理权的接收人消费一次，旧安装动作也留存副本去向', (t) => {
  const { origin, a, b, publish } = fixture(t)
  const id = publish(1, { audience: 'selected', targets: [a.team], delivery: 'direct' })
  const editor = a.invite('editor')
  const install = {
    op: 'catalog.install',
    id,
    scope: 'team',
    files: [{ name: 'extra.txt', text: '传入的附件' }],
  }
  assert.throws(() => a.act(install, editor), denied)
  assert.throws(() => b.act(install), denied)
  assert.throws(() => a.act({ ...install, scope: 'personal' }), denied)
  const local = a.act(install)
  const record = a.api({ op: 'list' }).entries[0]
  assert.equal(record.state, 'installed')
  assert.equal(record.local, local)
  assert.equal(record.owner, a.user)
  assert.equal(record.mode, 'copy')
  assert.equal(origin.entry(record.id).teamId, a.team)
  assert.doesNotMatch(JSON.stringify(a.space().skills), /传入的附件|私人材料|附件标记/)
  assert.throws(() => a.act(install), denied)
  assert.throws(() => a.doAction(record.id, 'install'), denied)
  assert.equal(a.space().skills.length, 1)
  origin.doAction(record.id, 'revoke', { note: '结束定向批准' })
  assert.equal(a.entry(record.id).followUp, 'needed')
  assert.equal(a.space().skills[0].enabled, true)
})

test('接收方把独立副本改为专属后，移交处置责任不授予原文或编辑权', (t) => {
  const { origin, a, publish, receive, draft, db } = fixture(t)
  const listed = publish()
  const { id, local } = receive(listed, 'copy')
  const manager = a.invite('publisher')
  const agent = a.act({
    op: 'agent.save',
    config: { ...emptyConfig('local'), name: '专人使用', prompt: '核对' },
  })
  a.act({
    ...draft,
    id: local,
    v: 1,
    scope: 'restricted',
    slug: 'received-copy',
    agentIds: [agent],
    content: '接收方本地专属标记',
    confirmAccess: true,
  })
  assert.throws(() => a.doAction(id, 'transfer', { owner: manager }, manager), denied)
  a.doAction(id, 'transfer', { owner: manager })
  assert.equal(a.entry(id).owner, manager)
  assert.equal(a.entry(id).local, local)
  assert.equal(a.api({ op: 'list' }, manager).entries[0].local, undefined)
  assert.ok(!db.state(manager, a.team).team.skills.some((s) => s.id === local))
  origin.act({ op: 'catalog.decide', id: listed, status: 'removed' })
  const report = { outcome: 'disabled', note: '已线下确认' }
  assert.throws(() => a.doAction(id, 'report', report, manager), denied)
  assert.ok(a.space().skills.find((s) => s.id === local)?.enabled)
  a.act({ op: 'skill.toggle', id: local, v: 2 })
  a.doAction(id, 'report', report, manager)
  assert.equal(origin.entry(id).followUp, 'reported')
  assert.doesNotMatch(JSON.stringify(origin.entry(id)), /接收方本地专属标记|已线下确认/)
  assert.ok(!db.state(manager, a.team).team.skills.some((s) => s.id === local))
})

test('连续输出两段期间撤回跨团队引用，迟到答复不交付且再次运行不会产生模型调用', async (t) => {
  const { origin, a, publish, receive, db } = fixture(t)
  const { id, local } = receive(publish())
  const agent = a.act({
    op: 'agent.save',
    config: { ...emptyConfig('local'), name: '核对', prompt: '整理', skills: [{ id: local, v: 1 }] },
  })
  a.act({ op: 'agent.publish', id: agent, rev: 1, audience: 'team', note: '' })
  let calls = 0
  const events: unknown[] = []
  const rt = new Runtime(db, async ({ emit }) => {
    calls++
    emit('撤权前的首段')
    origin.doAction(id, 'revoke', { note: '收回授权' })
    emit('迟到的受限标记')
    return { text: '迟到的受限标记', tokens: 1 }
  })
  const run = () =>
    rt.run(
      a.user,
      { team: a.team, id: agent, rev: 1, mode: 'live', text: '整理' },
      new AbortController().signal,
      (e) => events.push(e),
    )
  await run()
  assert.equal(db.runs(a.team)[0].status, 'error')
  assert.match(JSON.stringify(events), /撤权前的首段/)
  assert.doesNotMatch(JSON.stringify(events), /迟到的受限标记/)
  await assert.rejects(run, /Skill/)
  assert.equal(calls, 1)
})
