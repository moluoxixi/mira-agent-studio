import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { Lab } from '../stack/engine.ts'
import type { Run } from '../../shared/types.ts'

// Launched only by the cancellation integration test, in a new process group.
test('等待外层验收程序停止', async (t) => {
  if (!process.env.MIRA_ACCEPTANCE_ID) throw Error('需要独立的验收标识')
  const lab = new Lab(t)
  await lab.service('redis', { mem: 160 })
  const pool = lab.sandbox()
  const run = {} as Run
  const lease = await pool.start(run, AbortSignal.timeout(95000), async () => ({
    text: 'fixture',
    tokens: 1,
  }))
  try {
    console.log('MIRA-STOP-READY ' + run.isolation!.worker)
    await wait(90000)
  } finally {
    await lease.close()
  }
})
