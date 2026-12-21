import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { Lab, secret } from './engine.ts'
import { central } from './storage.ts'
import { PostgresControl } from '../../apps/api/src/infrastructure/storage/postgres.ts'
import { archiveCentral, restoreCentral } from '../../apps/api/src/infrastructure/storage/central-backup.ts'
import { backupData } from '../../apps/api/src/infrastructure/storage/backup.ts'
import { closeStorage } from '../../apps/api/src/infrastructure/storage/storage.ts'
import { Store } from '../../apps/api/src/infrastructure/storage/store.ts'
import { Runtime } from '../../apps/api/src/modules/runtime/runtime.ts'
import { Jobs } from '../../apps/api/src/modules/jobs/jobs.ts'
import { launch } from './web.ts'

test(
  'SQLite 快照导入中心、完整对象加密备份和异地恢复。恢复不会重放，坏快照、被占用的目标和不可用的存储停止写入',
  { timeout: 180000 },
  async (t) => {
    const lab = new Lab(t)
    const { env, blobs } = await central(lab)
    const localPath = join(lab.root, 'source.sqlite')
    const local = new Store(localPath)
    const admin = local.onboard()
    const password = secret()
    await local.editAccount(admin.user, { op: 'profile', name: '维护员', login: 'restore-user', password })
    const state = local.state(admin.user)
    const team = state.team.id
    const marker = secret()
    const connection = String(
      local.execute(admin.user, {
        team,
        op: 'connector.save',
        kind: 'mcp',
        name: '测试',
        url: 'https://example.test/mcp',
        key: marker,
      }),
    )
    const kb = String(local.execute(admin.user, { team, op: 'kb.create', name: '制度' }))
    local.execute(admin.user, {
      team,
      op: 'kb.save',
      id: kb,
      name: '交接规则',
      content: '交接编号 ' + marker + ' 确认后请留档。',
    })
    const origin = new Jobs(new Runtime(local)).start(admin.user, {
      op: 'send',
      team,
      agent: state.team.agents[0].id,
      v: 1,
      text: '请核对',
      files: [{ name: '交接.txt', text: marker }],
      due: Date.now() + 3600000,
    })
    local.execute(admin.user, { team, op: 'invite', role: 'member' })
    const localCopy = await backupData(localPath, join(lab.root, 'snapshots'))
    local.db.close()
    const cfg = process.env
    cfg.MIRA_MASTER_KEY = randomBytes(32).toString('base64')
    cfg.MIRA_STORAGE_ID = 'invalid-key'
    await assert.rejects(restoreCentral(localCopy.dir, true), /凭据不可用/)
    cfg.MIRA_MASTER_KEY = env.MIRA_MASTER_KEY
    cfg.MIRA_STORAGE_ID = env.MIRA_STORAGE_ID
    const imported = await restoreCentral(localCopy.dir, true)
    assert.ok(imported.count > 0)
    await assert.rejects(restoreCentral(localCopy.dir, true), /已有数据/)
    const archive = await archiveCentral(lab.root)
    const bytes = readFileSync(archive.file)
    for (const value of [marker, admin.user, team, password, '交接规则']) assert.ok(!bytes.includes(value))
    cfg.MIRA_STORAGE_ID = env.MIRA_STORAGE_ID + '-restore'
    const broken = join(lab.root, 'truncated.mira')
    writeFileSync(broken, bytes.subarray(0, bytes.length - 70))
    await assert.rejects(restoreCentral(broken), /不完整/)
    const copy = await restoreCentral(archive.file)
    assert.ok(copy.count > 0)
    const check = await PostgresControl.open()
    try {
      assert.equal(check.session(admin.token), undefined)
      assert.equal(check.db.prepare('SELECT count(*) AS n FROM invites').get()!.n, 0)
      const session = await check.login({ op: 'login', login: 'restore-user', password })
      assert.equal(session.user, admin.user)
      assert.ok(check.registry.get(team, connection)?.key === marker)
      const restored = new Jobs(new Runtime(check)).read(session.user, team, origin.id)
      assert.equal(restored.status, 'paused')
      assert.ok(restored.files[0].text === marker)
      const recovered = check.space(session.user, team).team
      const library = recovered.services.find((s) => s.id === kb)!
      assert.equal(library.policy?.scope, 'selected')
      assert.throws(() => check.knowledge.search(recovered, kb, '交接编号'), /访问身份/)
      assert.throws(() => check.knowledge.search(recovered, kb, '交接编号', ['unknown']), /已离开团队/)
      assert.ok(
        check.knowledge
          .search(recovered, kb, '交接编号', [session.user])
          .some((d) => d.text.includes(marker) && d.origin?.library === kb),
      )
      await assert.rejects(archiveCentral(lab.root), /实例在运行/)
    } finally {
      await closeStorage(check)
    }
    cfg.MIRA_STORAGE_ID = env.MIRA_STORAGE_ID
    const original = await PostgresControl.open()
    const login = await original.login({ op: 'login', login: 'restore-user', password })
    const next = await launch(lab, { db: original, admin: login })
    const api = next.api(team)
    await api.call('state')
    await blobs.remove()
    await api.call(
      'action',
      { op: 'kb.save', id: kb, name: '未提交记录', content: '对象服务停机时不应报告已写入。' },
      503,
    )
    await api.call('state', {}, 503)
    assert.ok(!next.db.control?.info().online)
    await next.stop()
    await assert.rejects(PostgresControl.open(), /无法读取中心存储/)
  },
)
