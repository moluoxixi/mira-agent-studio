import assert from 'node:assert/strict'
import { test } from 'node:test'
import { standardEnvironment } from '@mira/domain/execution'
import type { Run } from '@mira/domain/types'
import { AppError, digest, uid } from '../../apps/api/src/domain/core.ts'
import { configureEnvironment } from '../../apps/api/src/modules/execution/environments.ts'
import { makeRunner } from '@mira/runner/controller'
import { Store } from '../../apps/api/src/infrastructure/storage/store.ts'
import { Lab } from './engine.ts'
import { launch } from './web.ts'

test('指定沙箱须同时具备部署和团队管理权限，移交后仍可修改执行程序并使用原沙箱', async (t) => {
  const web = await launch(new Lab(t), { generate: async (g) => ({ text: g.text, tokens: 1 }) })
  const admin = web.api(web.team)
  const account = web.db.onboard()
  const business = web.api(web.team, account)
  await business.act({ op: 'team.join', code: await admin.act({ op: 'invite', role: 'publisher' }) })
  const request = { ...standardEnvironment, op: 'save', sandbox: 'docker' }
  await business.call('environments', request, 403)
  await admin.call('environments', request)
  const pinned = (await admin.state()).team.environments![0]
  assert.equal(pinned.sandbox, 'docker')
  assert.ok(pinned.image)
  assert.equal((await business.state()).team.environments![0].sandbox, undefined)
  await admin.act({ op: 'team.transfer', id: account.user })
  const state = await business.state()
  assert.equal(state.role, 'owner')
  assert.equal(state.me.operator, false)
  const displayed = state.team.environments![0]
  assert.ok(!('sandbox' in displayed) && !('image' in displayed))
  await admin.call('environments', { ...pinned, op: 'save' }, 403)
  await business.call('environments', { ...request, id: '', name: '尝试指定沙箱' }, 403)
  for (const sandbox of ['docker', 'default', 'opensandbox']) {
    await business.call('environments', { ...displayed, op: 'save', sandbox }, 403)
  }
  await business.call('environments', { ...displayed, op: 'save', steps: 4, engine: 'codex' })
  const saved = web.db.space(account.user, web.team).team.environments![0]
  assert.equal(saved.sandbox, 'docker')
  assert.equal(saved.image, pinned.image)
  assert.equal(saved.engine, 'codex')
  assert.equal(saved.revision, 3)
  const task = await business.call('jobs', {
    op: 'send',
    agent: state.team.agents[0].id,
    v: 1,
    text: '检查隔离环境',
  })
  const result = await business.job(task)
  assert.equal(result.status, 'done', result.error)
  assert.ok(!('environments' in result))
  assert.equal(web.db.runs(web.team)[0].isolation?.provider, 'docker')
  assert.equal(web.pool.info().active, 0)
  assert.equal(web.pool.info().cleanup, 0)
  const after = await business.state()
  assert.equal(after.runs[0].isolation?.state, 'released')
  assert.equal(after.runs[0].isolation?.engine, 'codex')
  assert.ok(after.runs[0].isolation?.policyChecked)
  assert.doesNotMatch(JSON.stringify(after), /docker|sha256:/i)
  assert.ok(after.audits.some((a) => a.detail === 'Codex · v3'))
  for (const op of ['runs', 'changes']) {
    const visible = await business.call('records', { op })
    assert.ok(visible.total)
    assert.doesNotMatch(JSON.stringify(visible.items), /docker|sha256:/i)
    assert.equal((await business.call('records', { op, q: 'docker' })).total, 0)
    assert.ok((await admin.call('records', { op, q: 'docker' })).total > 0)
  }
  const { result: id } = await business.call('environments', {
    ...displayed,
    op: 'save',
    id: '',
    name: '采购复核',
  })
  assert.equal(
    web.db.space(account.user, web.team).team.environments!.find((e) => e.id === id)?.sandbox,
    'opensandbox',
  )
})

test('工作区验证完成时再次核对部署权限，撤权后不写入高级配置', async (t) => {
  const web = await launch(new Lab(t))
  const replacement = web.db.onboard().user
  const operators = process.env.MIRA_OPERATORS
  t.after(() => {
    if (operators === undefined) delete process.env.MIRA_OPERATORS
    else process.env.MIRA_OPERATORS = operators
  })
  await assert.rejects(
    configureEnvironment(
      web.db,
      web.pool,
      web.admin.user,
      { ...standardEnvironment, op: 'save', team: web.team, sandbox: 'docker' },
      () => {
        process.env.MIRA_OPERATORS = replacement
      },
    ),
    /仅部署管理员/,
  )
  assert.equal(web.db.space(web.admin.user, web.team).team.environments, undefined)
  assert.equal(web.pool.info().active, 0)
  assert.equal(web.pool.info().cleanup, 0)
})

test('工作镜像不可用时，团队收到重试指引，仅部署管理员可查看底层诊断', async (t) => {
  const lab = new Lab(t)
  const pool = makeRunner(lab.root, 'docker', 'sha256:' + digest(uid()))!
  lab.after(() => pool.shutdown())
  const db = new Store(':memory:')
  lab.after(() => db.db.close())
  const operator = db.onboard().user
  const owner = db.onboard().user
  const save = (user: string) => {
    const team = db.profile(user).teams[0].id
    const input = { team, op: 'save', name: '采购复核', engine: 'dsh', steps: 3, enabled: true }
    return configureEnvironment(db, pool, user, input, () => {})
  }
  const publicError = (error: unknown) => {
    assert.ok(error instanceof AppError && error.status === 503)
    assert.match(error.message, /部署管理员/)
    assert.doesNotMatch(error.message, /docker|opensandbox|sha256:/i)
    return true
  }
  await assert.rejects(save(owner), publicError)
  await assert.rejects(save(operator), /Docker/)
  assert.equal(db.space(owner, db.profile(owner).teams[0].id).team.environments, undefined)
  const run = {} as Run
  await assert.rejects(
    pool.start(run, AbortSignal.timeout(30000), async () => assert.fail('不得调用模型')),
    publicError,
  )
  assert.equal(run.isolation?.state, 'failed')
  assert.match(pool.info().problem || '', /Docker/)
  assert.equal(pool.info().active, 0)
  assert.equal(pool.info().cleanup, 0)
})

test('仅部署 Docker 时，普通团队新建环境按部署设置验证，停用后重新启用也保留沙箱', async (t) => {
  const lab = new Lab(t)
  const pool = makeRunner(lab.root, 'docker')!
  lab.after(() => pool.shutdown())
  const db = new Store(':memory:')
  lab.after(() => db.db.close())
  db.onboard()
  const { user } = db.onboard()
  const team = db.profile(user).teams[0].id
  const save = (settings: object) =>
    configureEnvironment(db, pool, user, { op: 'save', team, ...settings }, () => {})
  const id = await save({ name: '日常办公', engine: 'dsh', steps: 3, enabled: true })
  const visible = () => db.state(user, team).team.environments!.find((e) => e.id === id)!
  const stored = () => db.space(user, team).team.environments!.find((e) => e.id === id)!
  assert.equal(stored().sandbox, 'docker')
  assert.equal(visible().sandbox, undefined)
  await save({ ...visible(), enabled: false })
  assert.ok(!stored().enabled)
  assert.equal(stored().sandbox, 'docker')
  await save({ ...visible(), enabled: true })
  assert.equal(stored().sandbox, 'docker')
  assert.equal(visible().revision, 3)
  assert.equal(pool.info().active, 0)
  assert.equal(pool.info().cleanup, 0)
})
