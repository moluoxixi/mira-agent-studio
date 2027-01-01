import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, fork } from 'node:child_process'
import { once } from 'node:events'
import { acquireInstance } from '@mira/executor/runner/instance'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { Run } from '@mira/executor/runner/execution'
import { AppError, digest, uid } from '@mira/server/guards'
import type { Generate } from '@mira/executor/runner/ports'
import { makeRunner, localDocker, runnerReceipt } from '@mira/executor/runner/controller'
import { dockerEnv, offlineContainerArgs } from '@mira/executor/runner/sandbox'

const { host, config } = localDocker()
const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8', timeout: 10000, env: dockerEnv(host, config) }).trim()
const workers = () =>
  new Map(
    docker('ps', '-aq', '--no-trunc', '--filter', 'label=mira-lease')
      .split('\n')
      .filter(Boolean)
      .map((id) => [digest(id).slice(0, 16), id]),
  )
const request = (text: string, signal = AbortSignal.timeout(45000)): Parameters<Generate>[0] => ({
  text,
  signal,
  history: [],
  system: '仅返回标记',
  model: { provider: 'local', id: 'probe', ready: true, name: 'probe', context: 8192 },
  emit: () => {},
})
const ok: Generate = async (g) => ({ text: g.text, tokens: 1 })
function sandbox(t: TestContext, mode = 'opensandbox', image?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-tenant-test-'))
  const isolated = makeRunner(dir, mode, image)!
  t.after(async () => {
    try {
      await isolated.shutdown()
      assert.equal(isolated.info().active, 0)
      assert.equal(isolated.info().cleanup, 0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  return isolated
}
function checkRun(r: Run, success = true) {
  assert.ok(r.isolation?.policyChecked)
  assert.equal(r.isolation.state, 'released')
  assert.equal(!!r.isolation.harnessCompleted, success)
  assert.ok(r.isolation.worker && !workers().has(r.isolation.worker))
  assert.ok(!('reservedCost' in r))
  assert.ok(!('reservedTokens' in r))
  return r.isolation.worker
}
function offlinePython(source: string, ...args: string[]) {
  const { image } = JSON.parse(readFileSync(runnerReceipt, 'utf8'))
  assert.match(image, /^sha256:[a-f0-9]{64}$/)
  return docker(
    'run',
    '--rm',
    '--pull=never',
    ...offlineContainerArgs,
    '--label',
    'io.mira.acceptance=' + (process.env.MIRA_ACCEPTANCE_ID || uid()),
    image,
    'python',
    '-IBu',
    '-c',
    source,
    ...args,
  )
}

test('ARCH-04 · 工作镜像内的执行器和配置对非特权用户可读，文件不带写权限', () => {
  const output = offlinePython(`
from pathlib import Path
for name in ("worker.py", "engines.py", "example_engine.py", "cordis.patch.yml"):
    path = Path("/opt/mira", name)
    assert path.read_bytes() and not path.stat().st_mode & 0o222, name
    print(name)
`)
  assert.equal(output.split('\n').length, 4)
})

test('ARCH-04/12 · 引擎先读到结束消息时，每轮均等待发送线程确认再交给控制端', () => {
  const output = offlinePython(
    readFileSync(
      new URL('../../apps/executor/sandbox/tests/test_worker_schedule.py', import.meta.url),
      'utf8',
    ),
    'example',
  )
  assert.deepEqual(output.split('\n'), ['ready', 'generate', 'request', 'generate', 'done'])
})

for (const mode of ['opensandbox', 'docker'])
  test(
    mode + ' 同时启动两个独立容器，检查临时文件、身份、网络和资源，结束后不留工作区',
    { timeout: 120000 },
    async (t) => {
      const pool = sandbox(t, mode)
      await pool.health()
      const a: Run = {},
        b: Run = {}
      const aTurn = await pool.start(a, AbortSignal.timeout(75000), ok)
      try {
        const bTurn = await pool.start(b, AbortSignal.timeout(75000), ok)
        try {
          const active = workers()
          const first = active.get(a.isolation!.worker!)!,
            second = active.get(b.isolation!.worker!)!
          assert.ok(first && second && first !== second)
          assert.equal(pool.info().active, 2)
          const records = JSON.parse(docker('inspect', first, second))
          assert.notEqual(records[0].State.Pid, records[1].State.Pid)
          assert.notEqual(records[0].NetworkSettings.SandboxID, records[1].NetworkSettings.SandboxID)
          t.diagnostic(
            'MIRA-EVIDENCE ' +
              JSON.stringify({
                test: 'concurrent-' + mode,
                containers: records.length,
                distinctPids: new Set(records.map((r: any) => r.State.Pid)).size,
                distinctNetworkNamespaces: new Set(records.map((r: any) => r.NetworkSettings.SandboxID)).size,
                limits: records.map((r: any) => ({
                  user: r.Config.User,
                  network: r.HostConfig.NetworkMode,
                  readOnly: r.HostConfig.ReadonlyRootfs,
                  processes: r.HostConfig.PidsLimit,
                  bytes: r.HostConfig.Memory,
                  cpus: r.HostConfig.NanoCpus / 1e9,
                })),
              }),
          )
          for (const c of records) {
            const h = c.HostConfig
            assert.equal(c.Config.User, '65532:65532')
            assert.ok(
              !c.Config.Env.some((k: string) =>
                /(PASSWORD|SECRET|TOKEN|API_KEY|CREDENTIAL|BROKER|MIRA_MASTER)/i.test(k),
              ),
            )
            assert.ok(!h.Binds?.length && !h.Privileged && h.ReadonlyRootfs && h.AutoRemove)
            assert.equal(h.NetworkMode, 'none')
            assert.equal(h.NanoCpus, 1000000000)
            assert.equal(h.Memory, 512 * 1024 ** 2)
            assert.equal(h.MemorySwap, h.Memory)
            assert.equal(h.PidsLimit, 64)
            assert.deepEqual(h.CapDrop, ['ALL'])
            assert.equal(Object.keys(h.Tmpfs).join(','), '/tmp')
            assert.ok(!Object.values(c.NetworkSettings.Ports || {}).some(Boolean))
          }
          // Only synthetic markers in these two test-owned RAM disks.
          const marker = uid()
          const files =
            'from pathlib import Path; import sys; paths=[Path("/dev/shm/mira/marker"),Path("/tmp/marker")];'
          docker(
            'exec',
            first,
            'python',
            '-IBc',
            files + '[p.write_text(sys.argv[1]) for p in paths]',
            marker,
          )
          assert.equal(
            docker(
              'exec',
              first,
              'python',
              '-IBc',
              files + 'print(all(p.read_text()==sys.argv[1] for p in paths))',
              marker,
            ),
            'True',
          )
          assert.equal(
            docker('exec', second, 'python', '-IBc', files + 'print(all(not p.exists() for p in paths))'),
            'True',
          )
          const otherMarker = uid()
          assert.notEqual(marker, otherMarker)
          docker(
            'exec',
            second,
            'python',
            '-IBc',
            files + '[p.write_text(sys.argv[1]) for p in paths]',
            otherMarker,
          )
          for (const [id, value] of [
            [first, marker],
            [second, otherMarker],
          ]) {
            assert.equal(
              docker(
                'exec',
                id,
                'python',
                '-IBc',
                files + 'print(all(p.read_text()==sys.argv[1] for p in paths))',
                value,
              ),
              'True',
            )
          }
          const [one, two] = await Promise.all([
            aTurn.generate(request('/示例 甲\n中文')),
            bTurn.generate(request('乙')),
          ])
          assert.equal(one.text, '/示例 甲\n中文')
          assert.equal(two.text, '乙')
          await assert.rejects(aTurn.generate(request('不得复用')), AppError)
        } finally {
          assert.equal(await bTurn.close(), true)
        }
      } finally {
        assert.equal(await aTurn.close(), true)
        assert.equal(await aTurn.close(), true)
      }
      assert.notEqual(checkRun(a), checkRun(b))
      const probe = await pool.probe()
      assert.ok(probe.state === 'released' && probe.harnessCompleted && probe.policyChecked)
      assert.ok(!workers().has(probe.worker!))
    },
  )

test('工作镜像不可用时在模型调用前中止，不回落到本机执行', { timeout: 45000 }, async (t) => {
  const pool = sandbox(t, 'opensandbox', 'sha256:' + digest(uid()))
  const run: Run = {}
  let called = false
  await assert.rejects(
    pool.start(run, AbortSignal.timeout(30000), async (input) => {
      called = true
      return ok(input)
    }),
  )
  assert.equal(called, false)
  assert.equal(pool.info().online, false)
  assert.equal(run.isolation?.state, 'failed')
})

test('中途取消生成会终止通道，释放后可以重新申请全部容量', { timeout: 60000 }, async (t) => {
  const pool = sandbox(t)
  const stop = new AbortController()
  const run: Run = {}
  const grant = pool.reserve(pool.limit)
  const lease = await pool.start(
    run,
    stop.signal,
    async (input) => {
      stop.abort()
      await wait(1000, undefined, { signal: input.signal })
      return ok(input)
    },
    grant,
  )
  try {
    assert.throws(() => pool.reserve(1), AppError)
    await assert.rejects(lease.generate(request('取消', stop.signal)))
  } finally {
    assert.equal(await lease.close(), true)
    grant.release()
  }
  assert.ok(pool.available(pool.limit))
  checkRun(run, false)
})

for (const mode of ['docker', 'opensandbox'])
  test(mode + ' 执行进程异常退出后按原租约回收，不触及另一实例', { timeout: 120000 }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'mira-lost-'))
    const other = sandbox(t, 'docker')
    const different: Run = {}
    const held = await other.start(different, AbortSignal.timeout(100000), ok)
    const child = fork(new URL('./fixtures/interrupted.ts', import.meta.url), [dir, mode], {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: tmpdir(),
        MIRA_DOCKER_HOST: host,
      },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    })
    let recovered: ReturnType<typeof makeRunner>
    try {
      const [notice] = await once(child, 'message', { signal: AbortSignal.timeout(70000) })
      assert.ok(notice.worker && workers().has(notice.worker))
      const exit = once(child, 'exit')
      child.kill('SIGKILL')
      await exit
      const guard = acquireInstance(dir)
      try {
        recovered = makeRunner(dir, mode)!
        assert.equal(recovered.info().cleanup, 1)
        for (let n = 0; n < 8 && !(await recovered.cleanupOld()); n++) await wait(200)
        assert.equal(recovered.info().cleanup, 0)
        assert.ok(!workers().has(notice.worker))
        assert.ok(workers().has(different.isolation!.worker!))
        assert.equal(await recovered.cleanupOld(), true)
      } finally {
        guard.close()
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null && child.connected) child.disconnect()
      try {
        assert.ok(await held.close())
        await recovered?.shutdown()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

test(
  '同一断网策略下 DSH 与 Codex 均能提出能力请求，收到反馈后在同一工作区继续',
  { timeout: 150000 },
  async (t) => {
    const pool = sandbox(t)
    const { standardEnvironment } = await import('@mira/executor/runner/execution')
    for (const engine of ['dsh', 'codex'] as const) {
      const signal = AbortSignal.timeout(65000)
      const run: Run = {}
      let turns = 0
      const lease = await pool.start(
        run,
        signal,
        async (g) => {
          const answer = ++turns === 1 ? '{"action":"call","id":"K1","args":{"query":"复核"}}' : '核对完成'
          if (turns === 2) assert.equal(g.system, '二次查询结果')
          return { text: answer, tokens: 2 }
        },
        undefined,
        undefined,
        { ...standardEnvironment, engine },
      )
      try {
        const answer = await lease.generate(
          { ...request('验证受控多轮'), signal },
          {
            rounds: 3,
            next: async (op) => {
              assert.deepEqual(op, { action: 'call', id: 'K1', args: { query: '复核' } })
              return '二次查询结果'
            },
          },
        )
        assert.equal(answer.text, '核对完成')
        assert.equal(answer.tokens, 4)
        assert.equal(turns, 2)
      } finally {
        await lease.close()
      }
      assert.equal(run.isolation?.rounds, 2)
      assert.equal(run.isolation?.engine, engine)
      assert.equal(
        run.isolation?.engineVersion,
        (await import('@mira/executor/runner/execution')).runtimeVersion[engine],
      )
      t.diagnostic(engine + ' · ' + checkRun(run) + ' · 2 轮')
    }
  },
)
