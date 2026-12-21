import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { AppError } from '@mira/runner/guards'
import type { UpdateModels } from '@mira/contracts/models'

test('两次模型设置从相同快照出发，过期请求回滚并保留第一份设置和审计', (t) => {
  const db = new Store(':memory:', () =>
    ['local', 'small', 'large'].map((id) => ({
      id,
      name: id,
      provider: 'local',
      ready: true,
      context: 4096,
    })),
  )
  t.after(() => db.db.close())
  const { user } = db.onboard()
  const team = db.profile(user).teams[1].id
  const { models, defaultModel } = db.space(user, team).team
  const input: UpdateModels = {
    op: 'model.update',
    models: ['local', 'small'],
    defaultModel: 'small',
    previous: { models, defaultModel },
  }
  db.execute(user, { ...input, team })
  const state = db.state(user, team)
  assert.equal(state.team.defaultModel, 'small')
  assert.throws(
    () => db.execute(user, { ...input, team, models: ['large'], defaultModel: 'large' }),
    (err) => err instanceof AppError && err.status === 409,
  )
  const result = db.state(user, team)
  assert.equal(result.team.defaultModel, 'small')
  assert.deepEqual(result.team.models, ['local', 'small'])
  assert.deepEqual(result.audits, state.audits)
})
