import { test } from 'node:test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { digest, uid } from '../../../apps/api/src/domain/core.ts'
import { target } from '@mira/runner/worker-wire'
import { RemoteRunner, workerCall } from '../../../apps/api/src/modules/execution/remote-runner.ts'
import { localDocker, runnerReceipt } from '@mira/runner/controller'
import { Store } from '../../../apps/api/src/infrastructure/storage/store.ts'
import type { Run } from '@mira/domain/types'
import { standardEnvironment } from '@mira/domain/execution'

async function port() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  await new Promise<void>((done) => server.close(() => done()))
  return port
}
test('ARCH-05 至 09 · 两个独立进程并行，在 DSH 回答时关闭原进程，由另一节点接管，再核对并回收原容器', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mira-remote-'))
  const db = new Store(':memory:')
  const image = JSON.parse(readFileSync(runnerReceipt, 'utf8')).image
  const children = new Set<ChildProcess>()
  const stop = async (child: ChildProcess, hard = false) => {
    if (child.exitCode !== null || child.signalCode !== null) return
    child.kill(hard ? 'SIGKILL' : 'SIGTERM')
    await once(child, 'exit')
  }
  t.after(async () => {
    await Promise.all([...children].map((p) => stop(p)))
    db.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  async function boot(name: string, p: number, key: string) {
    const child = spawn(process.execPath, ['apps/executor/src/main.ts'], {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        MIRA_DOCKER_HOST: localDocker().host,
        MIRA_WORKER_NAME: name,
        MIRA_WORKER_KEY: key,
        MIRA_WORKER_PORT: String(p),
        MIRA_WORKER_DIR: root,
        MIRA_SANDBOX: 'docker',
        MIRA_SANDBOX_LIMIT: '2',
      },
    })
    children.add(child)
    await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(() => {
        throw Error('节点启动失败')
      }),
    ])
    return { child, node: target(name, key, 'http://127.0.0.1:' + p) }
  }
  const key = digest(uid()),
    p = await port()
  const a = await boot('one', p, key),
    b = await boot('two', await port(), digest(uid()))
  const remote = new RemoteRunner([a.node, b.node], 'docker', image, 3)
  await remote.health()
  assert.equal(remote.info().workers?.online, 2)
  const first = { id: uid(), at: Date.now(), status: 'running' } as Run,
    second = { ...first, id: uid() }
  const team = uid(),
    signal = AbortSignal.timeout(60000)
  let count = 0
  const persist = async () => db.saveRun(team, first)
  const [x, y] = await Promise.all([
    remote.start(
      first,
      signal,
      async () => {
        count++
        await stop(a.child, true)
        return { text: '换节点成功', tokens: 2 }
      },
      undefined,
      persist,
    ),
    remote.start(second, signal, async () => ({ text: '第二项', tokens: 2 }), undefined, undefined, {
      ...standardEnvironment,
      engine: 'codex',
    }),
  ])
  const input = {
    model: { provider: 'local' as const, id: 'check', name: 'check', ready: true, context: 4096 },
    signal,
    system: '仅联调',
    text: '测试',
    history: [],
    emit: () => {},
  }
  try {
    assert.equal(first.isolation?.remote?.[0].node, 'one')
    assert.equal(second.isolation?.remote?.[0].node, 'two')
    assert.equal((await y.generate(input)).text, '第二项')
    assert.equal((await x.generate(input)).text, '换节点成功')
    assert.equal(count, 1)
    assert.equal(first.isolation?.remote?.length, 2)
    assert.equal(first.isolation?.protocol, 1)
  } finally {
    await Promise.all([x.close(), y.close()])
  }
  first.status = 'done'
  await persist()
  assert.equal(first.isolation?.state, 'cleanup-pending')
  assert.equal(second.isolation?.state, 'released')
  await boot('one', p, key)
  await remote.restore(db)
  assert.equal(db.pendingCleanup().length, 0)
  const ref = first.isolation!.remote![0]
  assert.equal((await workerCall(a.node, '/runs/' + ref.id, ref.scope)).state, 'released')
  const result = JSON.parse(
    String(db.db.prepare('SELECT body FROM runs WHERE id=?').get(first.id)?.body),
  ) as Run
  assert.equal(result.isolation?.recovered, true)
  assert.equal(result.isolation?.state, 'released')
  assert.equal(remote.info().active, 0)
  t.diagnostic(
    'MIRA-EVIDENCE ' +
      JSON.stringify({
        test: 'remote-takeover',
        nodes: 2,
        modelCalls: count,
        ack: first.isolation!.remote!.map((r) => r.cursor),
        recovered: true,
      }),
  )
})
