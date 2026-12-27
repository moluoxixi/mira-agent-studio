import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { once } from 'node:events'
import { acquireInstance } from '@mira/runner/instance'
import { makeRunner } from '@mira/runner/controller'
import { workerIdentity } from '@mira/runner/worker-wire'
import { createWorkerService } from './transport/worker-service.ts'
import { check, AppError } from '@mira/runner/guards'

process.umask(0o077)
async function main() {
  if (process.argv[2] === '--db03-once') {
    const { runRuntimeOnce } = await import('./transport/db03-runtime.ts')
    let body = ''
    process.stdin.setEncoding('utf8')
    for await (const part of process.stdin) {
      body += part
      check(body.length <= 16384)
    }
    const config = JSON.parse(body)
    const adapter =
      config.mockAliyun && (await import('./transport/aliyun-runtime.ts')).localAliyun(config.mockAliyun)
    const result = await runRuntimeOnce(config, adapter)
    process.stdout.write(JSON.stringify(result) + '\n')
    return
  }
  const node = workerIdentity(process.env.MIRA_WORKER_NAME || '', process.env.MIRA_WORKER_KEY || '')
  const directory = resolve(process.env.MIRA_WORKER_DIR || '.worker', node.name)
  const port = Number(process.env.MIRA_WORKER_PORT || 48232)
  check(Number.isInteger(port) && port >= 1 && port <= 65535, '请指定有效的节点端口')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const guard = acquireInstance(directory)
  const pool = makeRunner(directory)
  check(pool, '独立执行节点必须使用隔离环境')
  const service = createWorkerService(directory, node, pool)
  try {
    await pool.cleanupOld()
    await pool.health()
    service.http.listen(port, '127.0.0.1')
    await once(service.http, 'listening')
    console.log('Mira 独立执行节点 ' + node.name + ' · 127.0.0.1:' + port)
    const close = async () => {
      await service.drain()
      guard.close()
    }
    process.once('SIGTERM', close)
    process.once('SIGINT', close)
  } catch (e) {
    await service.drain(0)
    guard.close()
    throw e
  }
}
try {
  await main()
} catch (e) {
  console.error(e instanceof AppError ? e.message : '请检查独立执行节点、工作目录和端口')
  process.exitCode = 1
} finally {
  if (process.connected) process.disconnect()
}
