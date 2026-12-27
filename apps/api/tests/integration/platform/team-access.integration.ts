import test from 'node:test'
import assert from 'node:assert/strict'
import { metrics } from '../../../src/modules/billing/billing-report.ts'
import { denied, fixture } from '../../helpers/workspace.ts'

test('团队、成员、模型和 Agent 限制及统计按范围生效', async (t) => {
  const { db, team, user, invite, act, chat, a, base } = fixture(t)
  const reader = invite('member')
  const limits = { op: 'quota.save', calls: 0, tokens: 0, cost: 0, rpm: 0, concurrent: 0 }
  act({ ...limits, scope: 'member', id: reader, calls: 1 })
  act({ ...limits, scope: 'agent', id: a.id, rpm: 2 })
  await chat({}, reader)
  await assert.rejects(chat({}, reader), /成员今日/)
  await chat()
  await assert.rejects(chat(), /请求过快/)
  act({ ...limits, scope: 'model', id: 'local', tokens: 8192 })
  await assert.rejects(chat({ id: base.agents[1].id }), /Token/)
  act({ op: 'quota.remove', scope: 'model', id: 'local' })
  act({ ...limits, scope: 'team', cost: 0.001 })
  await assert.rejects(chat({ id: base.agents[1].id }), /费用/)
  const report = (as: string) => {
    const { team: space, me } = db.space(as, team)
    return metrics(db, space, me, { op: 'stats', days: 7 })
  }
  assert.equal(report(user).totals.calls, 2)
  assert.equal(report(user).totals.tokens, 26)
  assert.equal(report(user).totals.cost, 0.000036)
  assert.equal(report(user).days.length, 7)
  assert.equal(report(reader).totals.calls, 1)
  assert.equal(report(reader).quotas.length, 1)
  assert.throws(() => act({ ...limits, scope: 'team', tokens: 10000 }, reader), denied)
})

test('平台账号给独立团队设置上限和连接，不能读取团队配置及会话', async (t) => {
  const { db, user, invite, chat, team, state } = fixture(t)
  const owner = invite('member')
  const independent = db.profile(owner).teams.find((t) => t.role === 'owner')!.id
  const platform = (op: string, x: any = {}, actor = user) =>
    db.platform(actor, { op, team: independent, ...x }) as any
  assert.throws(() => platform('list', {}, owner), denied)
  assert.throws(() => platform('connector.save', {}, owner), denied)
  assert.throws(() => db.state(user, independent), denied)
  const list = platform('list')
  assert.ok(list.teams.some((s: any) => s.id === independent))
  assert.doesNotMatch(JSON.stringify(list), /复核人|prompt|questions|token|access|memberships/)
  const extra = platform('connector.save', {
    name: '对话模型',
    kind: 'chat',
    url: 'https://models.example.test/v1',
    model: 'tiny',
    key: 'fake-key',
  })
  const granted = db.state(owner, independent)
  assert.ok(granted.providers.some((m) => m.id === extra.result))
  assert.ok(!granted.team.models.includes(extra.result))
  assert.doesNotMatch(JSON.stringify([granted, platform('connections')]), /fake-key/)
  assert.throws(
    () => db.execute(owner, { team: independent, op: 'connector.remove', id: extra.result }),
    denied,
  )
  assert.doesNotThrow(() => platform('ceiling', { team, ceiling: 1, previous: 0 }))
  assert.throws(() => platform('ceiling', { team, ceiling: 2, previous: 0 }), /上限已变化/)
  db.execute(user, { team, op: 'team.update', budget: 8000, name: state().team.name })
  await chat()
  await assert.rejects(chat(), /平台分配.*上限/)
  platform('ceiling', { team, ceiling: 0, previous: 1 })
  await chat()
  assert.equal(state().today, 2)
})

test('同一账号离开再加入不会自动恢复指定成员授权，管理员移交会撤销待用邀请', async (t) => {
  const { user, invite, chat, team, state, act, a, db } = fixture(t)
  const reader = invite('member'),
    publisher = invite('publisher')
  act({
    op: 'agent.publish',
    id: a.id,
    rev: a.rev,
    audience: 'selected',
    members: [reader],
    note: '限制名单',
  })
  await chat({ rev: 2 }, reader)
  act({ op: 'member.remove', id: reader })
  act({ op: 'team.join', code: act({ op: 'invite', role: 'member' }) }, reader)
  await assert.rejects(chat({ rev: 2 }, reader), denied)
  assert.ok(!state(reader).team.agents.some((x) => x.id === a.id))
  const invitation = act({ op: 'invite', role: 'member' })
  assert.throws(() => act({ op: 'team.transfer', id: reader }), /发布人/)
  act({ op: 'team.transfer', id: publisher })
  assert.equal(db.space(publisher, team).me.role, 'owner')
  assert.equal(db.space(user, team).me.role, 'publisher')
  assert.throws(() => act({ op: 'invite', role: 'member' }), denied)
  assert.throws(() => act({ op: 'team.join', code: invitation }, db.onboard().user), denied)
})
