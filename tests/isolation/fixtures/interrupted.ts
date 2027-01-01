import type { Run } from '@mira/executor/runner/execution'
import { makeRunner } from '@mira/executor/runner/controller'
import { acquireInstance } from '@mira/executor/runner/instance'
import { once } from 'node:events'

const [dir, mode] = process.argv.slice(2)
if (!process.send || !dir || !['opensandbox', 'docker'].includes(mode))
  throw Error('仅通过本地测试父进程启动')
const hold = acquireInstance(dir)
const runner = makeRunner(dir, mode)!
try {
  const run: Run = {}
  const lease = await runner.start(run, AbortSignal.timeout(80000), async () => ({
    text: '未调用',
    tokens: 0,
  }))
  try {
    process.send({ worker: run.isolation?.worker })
    await once(process, 'disconnect', { signal: AbortSignal.timeout(75000) })
  } finally {
    await lease.close()
  }
} finally {
  await runner.shutdown()
  hold.close()
}
