import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, existsSync, copyFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { backupData, restoreData } from '../../../src/infrastructure/storage/backup.ts'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'

test('在线快照完整可恢复，不能覆盖原目录，恢复后外部操作不自动执行', async (t) => {
  const dir = mkdtempSync(resolve(tmpdir(), 'mira-backup-'))
  const next = resolve(dir, 'restored')
  const db = new Store(resolve(dir, 'mira.sqlite'), () => [
    { id: 'local', name: 'test', context: 8192, provider: 'local', ready: true },
  ])
  let copy: Store | undefined
  t.after(() => {
    copy?.db.close()
    db.db.close()
    rmSync(dir, { force: true, recursive: true })
  })
  const session = db.onboard()
  const { team } = db.state(session.user)
  const key = 'internal-test-key'
  const model = String(
    db.execute(session.user, {
      op: 'connector.save',
      team: team.id,
      kind: 'chat',
      name: '对话',
      model: 'llm',
      key,
      url: 'https://test.example.test/v1',
    }),
  )
  const job = new Jobs(new Runtime(db)).start(session.user, {
    op: 'send',
    team: team.id,
    agent: team.agents[0].id,
    v: 1,
    text: '等待至明天',
    due: Date.now() + 86400000,
  })
  const backup = await backupData(resolve(dir, 'mira.sqlite'), resolve(dir, 'backup'))
  assert.ok(backup.requiresKey)
  assert.ok(!existsSync(resolve(backup.dir, 'connectors.key')))
  assert.equal(db.session(session.token), session.user)
  await assert.rejects(restoreData(backup.dir, dir), /EEXIST/)
  await restoreData(backup.dir, next)
  copy = new Store(resolve(next, 'mira.sqlite'))
  assert.equal(copy.session(session.token), undefined)
  const saved = new Jobs(new Runtime(copy)).read(session.user, team.id, job.id)
  assert.equal(saved.status, 'paused')
  assert.equal(saved.text, '等待至明天')
  if (!process.env.MIRA_MASTER_KEY) {
    assert.throws(() => copy!.registry.get(team.id, model), /凭据不可用/)
    assert.throws(
      () =>
        copy!.execute(session.user, {
          op: 'connector.save',
          team: team.id,
          kind: 'chat',
          name: '另一个',
          model: 'llm',
          key,
          url: 'https://test.example.test/v1',
        }),
      /恢复原连接密钥/,
    )
    copyFileSync(resolve(dir, 'connectors.key'), resolve(next, 'connectors.key'))
  }
  assert.equal(copy.registry.get(team.id, model)?.key, key)
  assert.equal(db.session(session.token), session.user)
  appendFileSync(resolve(backup.dir, 'mira.sqlite'), 'modified')
  await assert.rejects(restoreData(backup.dir, resolve(dir, 'broken')), /不匹配/)
})
