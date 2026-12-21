import { join } from 'node:path'
import { Store } from '../../../apps/api/src/infrastructure/storage/store.ts'
import { Jobs } from '../../../apps/api/src/modules/jobs/jobs.ts'
import { Runtime } from '../../../apps/api/src/modules/runtime/runtime.ts'
import { makeRunner } from '@mira/runner/controller'
import { acquireInstance } from '@mira/runner/instance'
import { setTimeout as wait } from 'node:timers/promises'

const [dir, mode] = process.argv.slice(2)
if (!process.send || !dir || !['opensandbox', 'docker'].includes(mode))
  throw Error('仅通过本地测试父进程启动')
const hold = acquireInstance(dir)
const db = new Store(join(dir, 'mira.sqlite'))
const { user } = db.onboard()
const { team } = db.state(user)
const sandbox = makeRunner(dir, mode)!
const runtime = new Runtime(
  db,
  async (g) => {
    const run = db.runs(team.id)[0]
    process.send!({ user, team: team.id, id: run.id, worker: run.isolation?.worker, job: run.job })
    await wait(60000, undefined, { signal: g.signal })
    return { text: '不应完成', tokens: 1 }
  },
  sandbox,
)
const jobs = new Jobs(runtime)
jobs.start(user, { op: 'send', team: team.id, agent: team.agents[0].id, v: 1, text: '服务重启演练' })
jobs.startWorker()
process.on('disconnect', async () => {
  await jobs.close()
  await sandbox.shutdown()
  db.db.close()
  hold.close()
  process.exit()
})
