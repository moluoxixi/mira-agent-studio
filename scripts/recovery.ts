// Offline acceptance harness. It accepts only a concurrency and a request count,
// never a source database, directory, URL, token or storage installation.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { defaultPlan, invalidPlan } from '@mira/domain/recovery'

process.umask(0o077)
const args = process.argv.slice(2)
const plan = defaultPlan('sqlite')
if (args.length) {
  plan.concurrency = Number(args[0])
  plan.requests = Number(args[1])
}
const error = invalidPlan(plan)
if (error || args.length > 2) {
  console.error(error || '用法为 node scripts/recovery.ts [并发数 请求总数]')
  process.exitCode = 1
} else {
  const dir = mkdtempSync(resolve(tmpdir(), 'mira-recovery-lab-'))
  console.log('本次演练专属目录', dir)
  // Import the application only after discarding deployment settings. Do not
  // load .env, real credentials, telemetry or any external provider.
  process.env = {
    TMPDIR: dir,
    MIRA_BACKUP_DIR: resolve(dir, 'images'),
    MIRA_RECOVERY_LEDGER_DIR: resolve(dir, 'ledger'),
    MIRA_MASTER_KEY: randomBytes(32).toString('base64'),
  }
  try {
    const { Store } = await import('../apps/api/src/infrastructure/storage/store.ts')
    const { backupCli } = await import('../apps/api/src/modules/recovery/public.ts')
    const { appendErasure } = await import('../apps/api/src/modules/recovery-guard/public.ts')
    const { recoveryApi, capacity, faults } =
      await import('../apps/api/src/modules/recovery-drills/public.ts')
    const { archiveProjection, restoreProjection } =
      await import('../apps/api/src/infrastructure/storage/central-backup.ts')
    const { AppError, digest } = await import('../apps/api/src/domain/core.ts')
    const store = new Store(resolve(dir, 'fixture.sqlite'), () => [])
    const copy = new Store(':memory:', () => [])
    try {
      const actor = store.onboard(),
        team = store.profile(actor.user).teams[0].id
      await store.editAccount(actor.user, {
        op: 'profile',
        login: 'lab.operator',
        name: '演练管理员',
        password: randomBytes(24).toString('hex'),
      })
      await backupCli(store)
      const damaged = await backupCli(store)
      appendFileSync(resolve(damaged.location, 'mira.sqlite'), 'simulated interruption')
      const board = await recoveryApi(
        store,
        actor.user,
        { op: 'preflight', team, confirm: true },
        digest(actor.token),
      )
      assert.ok('latest' in board && board.latest.preflight?.ok && board.latest.preflight.skipped === 1)
      const verified = board.latest.preflight
      const archived = await archiveProjection(store, resolve(dir, 'central'))
      const { count } = await restoreProjection(copy, archived.file)
      assert.ok(!copy.session(actor.token) && copy.registry.operator(actor.user))
      appendErasure(store.db, team, 'fixture', ['sample'])
      const stale = new Store(':memory:', () => [])
      let blocked = false
      try {
        await restoreProjection(stale, archived.file)
      } catch (e) {
        blocked = e instanceof AppError && e.status === 409
      } finally {
        stale.db.close()
      }
      assert.ok(blocked)
      const load = await capacity(plan, store.createRecoveryStore),
        incidents = await faults(store.createRecoveryStore)
      console.log(
        JSON.stringify(
          {
            范围: '本机 SQLite、中心加密归档与内存投影、真实任务队列和模拟模型，不连接外部依赖',
            恢复: {
              跳过损坏快照: verified.skipped,
              丢失窗口毫秒: verified.lossMs,
              耗时毫秒: verified.recoveryMs,
              核对项: verified.checks?.length,
            },
            中心投影: { 恢复行数: count, 撤权后阻止恢复: blocked },
            容量: load,
            故障: incidents,
          },
          null,
          2,
        ),
      )
      if (!load.ok || !incidents.ok) process.exitCode = 1
    } finally {
      copy.db.close()
      store.db.close()
    }
  } catch {
    console.error('隔离演练未完成，请用 npm run test:api 逐项定位。')
    process.exitCode = 1
  } finally {
    rmSync(dir, { recursive: true })
    console.log('本次演练目录已清理。')
  }
}
