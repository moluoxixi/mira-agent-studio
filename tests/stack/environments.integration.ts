import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Run } from '@mira/domain/types'
import { AppError, digest, uid } from '../../apps/api/src/domain/core.ts'
import { configureEnvironment } from '../../apps/api/src/modules/execution/environments.ts'
import { makeRunner } from '@mira/runner/controller'
import { Store } from '../../apps/api/src/infrastructure/storage/store.ts'
import { Lab } from './engine.ts'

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
