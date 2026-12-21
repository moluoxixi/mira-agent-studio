import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, denied } from '../../helpers/workspace.ts'
import { configureEnvironment, environment } from '../../../src/modules/execution/environments.ts'
import { verifyPath, environmentReports } from '../../../src/modules/execution/verify-path.ts'
import { standardEnvironment } from '@mira/domain/execution'
import type { Run } from '@mira/domain/types'
import type { Runner } from '@mira/runner/sandbox'
import type { Generate } from '../../../src/modules/models/models.ts'
import type { Environment } from '@mira/contracts/execution'

test('新环境同样约束手动使用和协作 Agent，复核后生成新版本，旧任务不能恢复已收紧的权限', async (t) => {
  const { db, user, team, state, invite, create, publish, send } = fixture(t)
  const agentTool = state().team.services.find((s) => s.capabilities.some((c) => c.kind === 'tool'))!
  const services = [{ id: agentTool.id, caps: [agentTool.capabilities[0].id] }]
  const child = create({ services })
  publish(child)
  const pool = {
    probe: async (engine: string) => ({
      engine,
      provider: 'docker',
      policyChecked: true,
      harnessCompleted: true,
      state: 'released',
      image: 'fixture-v1',
    }),
  } as unknown as Runner
  const configure = (env: Partial<Environment>, who = user) =>
    configureEnvironment(
      db,
      pool,
      who,
      { op: 'save', team, ...standardEnvironment, name: '仅本地整理', id: undefined, ...env },
      () => {},
    )
  const editor = invite('editor')
  await assert.rejects(configure({}, editor), denied)
  const id = await configure({ enforceAll: false })
  const latest = () => environment(db.space(user, team).team, id)
  assert.equal(latest().enforceAll, true)
  const a = create({ environment: id, services })
  assert.throws(() => publish(a), /不允许 MCP/)
  const parent = create({ environment: id, links: [{ id: child, v: 1, brief: '协作查询' }] })
  assert.throws(() => publish(parent), /不允许 MCP/)
  await configure({ id, allowTools: true })
  assert.equal(latest().revision, 2)
  publish(a)
  publish(parent)
  const prev = latest()
  await assert.rejects(configure({ id, revision: 1, allowTools: true }), /已变更/)
  await configure({ id, revision: 2 })
  assert.equal(state(editor).team.environmentHistory, undefined)
  assert.deepEqual(
    state().team.environmentHistory?.map((e) => e.revision),
    [1, 2],
  )
  assert.throws(() => environment(db.space(user, team).team, id, [prev]), /权限已收紧/)
  assert.throws(() => send({ agent: a }), /不允许 MCP/)
  assert.throws(() => send({ agent: parent }), /不允许 MCP/)
  await configure({ id, revision: 3, allowTools: prev.allowTools })
  assert.equal(latest().revision, 4)
  assert.ok(latest().allowTools)
})

test('联验只用本机模型和可选样例，检查输出回传、操作者、版本、取消与回收', async (t) => {
  const { db, user, team, state, invite } = fixture(t)
  const editor = invite('editor')
  const service = state().team.services.find((s) => s.capabilities.some((c) => c.kind === 'tool'))!
  let chunks = true,
    close = true,
    interrupted = false,
    attempts = 0,
    released = 0
  const pool = {
    start: async (run: Run, _signal: AbortSignal, gateway: Generate) => {
      attempts++
      return {
        generate: gateway,
        close: async () => {
          released++
          run.isolation = {
            engine: 'dsh',
            provider: 'docker',
            policyChecked: true,
            harnessCompleted: true,
            state: 'released',
          } as Run['isolation']
          return close
        },
      }
    },
  } as unknown as Runner
  const call = (who = user, revision = 1, sample?: string) => {
    const cancel = new AbortController()
    return verifyPath(
      db,
      pool,
      who,
      { team, op: 'check', id: 'standard', model: 'local', sample, revision },
      async (g) => {
        const code = g.text.split(' ').at(-1)!
        if (chunks) g.emit(code)
        if (interrupted) cancel.abort()
        return { text: code, tokens: 6 }
      },
      cancel.signal,
      () => true,
    )
  }
  await assert.rejects(call(editor), denied)
  await assert.rejects(call(user, 0), /已|刚刚变化/)
  await assert.rejects(call(user, 1, service.id), /未开放/)
  assert.equal(attempts, 0)
  assert.equal((await call()).chunks, 1)
  assert.equal(environmentReports(db, user, team).length, 1)
  assert.throws(() => environmentReports(db, editor, team), denied)
  const space = db.space(user, team).team
  db.write({
    ...space,
    environments: [{ ...standardEnvironment, revision: 2, allowTools: true, enforceAll: true }],
  })
  assert.deepEqual(environmentReports(db, user, team), [])
  const answer = await call(user, 2, service.id)
  assert.equal(answer.tool, 'lookup_product')
  chunks = false
  await assert.rejects(call(user, 2), /活动回传/)
  chunks = true
  close = false
  await assert.rejects(call(user, 2), /回收/)
  close = true
  interrupted = true
  await assert.rejects(call(user, 2), /停止/)
  assert.equal(attempts, 5)
  assert.equal(released, attempts)
  const latest = environmentReports(db, user, team)
  assert.deepEqual(
    latest.map((r) => r.status),
    ['cancelled', 'error', 'error', 'done'],
  )
  assert.equal(latest[3].chunks, 1)
  assert.equal(latest[3].tool, 'lookup_product')
  assert.doesNotMatch(JSON.stringify(latest), /A01|provider|challenge|sample|isolation|inputTokens/)
  assert.deepEqual(
    db
      .runs(team)
      .filter((r) => r.agentId === 'environment-check')
      .map((r) => r.status)
      .sort(),
    ['cancelled', 'done', 'done', 'error', 'error'],
  )
})
