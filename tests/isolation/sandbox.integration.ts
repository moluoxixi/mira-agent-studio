import { confirmEmployeeTrial } from '../helpers/employee-trial.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, fork } from 'node:child_process'
import { once } from 'node:events'
import { Jobs } from '../../apps/api/src/modules/jobs/jobs.ts'
import { acquireInstance } from '@mira/runner/instance'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { emptyConfig, type Run } from '@mira/domain/types'
import type { ChatRequest } from '@mira/contracts/sessions'
import { makeRunner, localDocker, runnerReceipt } from '@mira/runner/controller'
import { dockerEnv, offlineContainerArgs } from '@mira/runner/sandbox'
import { AppError, digest, uid } from '../../apps/api/src/domain/core.ts'
import { Runtime } from '../../apps/api/src/modules/runtime/runtime.ts'
import { Store } from '../../apps/api/src/infrastructure/storage/store.ts'
import { generate, unload, type Generate } from '../../apps/api/src/modules/models/models.ts'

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
  assert.ok(r.isolation?.policyChecked, r.error)
  assert.equal(r.isolation.state, 'released')
  assert.equal(!!r.isolation.harnessCompleted, success)
  assert.ok(r.isolation.worker && !workers().has(r.isolation.worker))
  assert.equal(r.reservedCost, undefined)
  assert.equal(r.reservedTokens, undefined)
  return r.isolation.worker
}
function space(t: TestContext) {
  const db = new Store(':memory:')
  t.after(async () => {
    await unload()
    db.db.close()
  })
  const owner = db.onboard().user,
    other = db.onboard().user
  const team = db.profile(owner).teams[0].id
  const agent = db.state(owner, team).team.agents[0]
  const q: ChatRequest = { team, mode: 'live', rev: 1, id: agent.id, text: '小林今天整理冰柜。' }
  const join = () =>
    db.execute(other, { op: 'team.join', code: db.execute(owner, { op: 'invite', team, role: 'member' }) })
  return { db, owner, other, team, q, join }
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
    readFileSync(new URL('../../deploy/sandbox/tests/test_worker_schedule.py', import.meta.url), 'utf8'),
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
      const a = {} as Run,
        b = {} as Run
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

test(
  '两个团队并发请求真实 Qwen，使用同一知识库和同名 Agent，按文件授权，召回、会话和运行记录隔离，撤权后停止',
  { timeout: 180000 },
  async (t) => {
    const { db, owner, other } = space(t)
    const pool = sandbox(t)
    const messages = new Map<string, string>()
    const runtime = new Runtime(
      db,
      async (g) => {
        messages.set(g.system.includes('3194') ? '甲' : '乙', JSON.stringify([g.text, g.history, g.system]))
        return generate(g)
      },
      pool,
    )
    const home = db.profile(owner).teams[0].id
    const kb = String(db.execute(owner, { op: 'kb.create', team: home, name: '排班制度' }))
    const createDoc = (number: string, area: string) =>
      String(
        db.execute(owner, {
          op: 'kb.save',
          team: home,
          id: kb,
          name: area + '交接规则',
          content: '早班交接的核对编号为 ' + number + '，交接时请核对该编号。',
        }),
      )
    const first = createDoc('3194', '南园'),
      second = createDoc('8752', '北园')
    const grant = (both: boolean) => {
      const current = db.state(owner, home).team.services.find((s) => s.id === kb)!
      const share = (id: string, doc: string) => ({
        team: db.profile(id).teams[1].id,
        level: 'read',
        members: [id],
        docs: [doc],
      })
      db.execute(owner, {
        op: 'kb.shares',
        team: home,
        id: kb,
        at: current.at,
        revision: current.policy!.revision,
        shares: [share(owner, first), ...(both ? [share(other, second)] : [])],
      })
    }
    grant(true)
    const setup = (user: string, doc: string) => {
      const team = db.profile(user).teams[1].id
      const s = db.state(user, team).team.services.find((x) => x.id === kb)!
      assert.deepEqual(
        s.documents?.map((d) => d.id),
        [doc],
      )
      const config = {
        ...emptyConfig('local'),
        name: '交接核对员',
        prompt: '从交接规则中抄写核对编号，保留原文数字。',
        library: { id: kb, caps: s.allowed },
      }
      const id = String(db.execute(user, { op: 'agent.save', team, config }))
      db.execute(user, { op: 'agent.publish', team, id, rev: 1, note: '试用', audience: 'team' })
      return { team, id, mode: 'live', rev: 1, text: '早班交接的核对编号是多少？' } as const
    }
    const left = setup(owner, first),
      right = setup(other, second)
    const ask = async (u: string, q: ChatRequest) => {
      const ev: any[] = []
      await runtime.run(u, q, AbortSignal.timeout(90000), (e) => ev.push(e))
      const done = ev.at(-1)
      assert.equal(done.type, 'done', done.message)
      assert.equal(
        ev
          .filter((e) => e.type === 'text')
          .map((e) => e.text)
          .join('')
          .trim(),
        done.text.trim(),
      )
      return { ev, done }
    }
    const [a, b] = await Promise.all([ask(owner, left), ask(other, right)])
    for (const [v, label, mine, theirs] of [
      [a, '甲', '3194', '8752'],
      [b, '乙', '8752', '3194'],
    ] as const) {
      assert.ok(v.done.text.includes(mine), v.done.text)
      assert.ok(messages.get(label)?.includes(mine))
      assert.ok(!JSON.stringify(v.ev).includes(theirs) && !messages.get(label)?.includes(theirs))
    }
    assert.notEqual(checkRun(db.runs(left.team)[0]), checkRun(db.runs(right.team)[0]))
    const denied = (e: any) => e instanceof AppError && e.status === 403
    await assert.rejects(ask(other, left), denied)
    await assert.rejects(ask(owner, { ...left, thread: b.done.thread }), denied)
    db.execute(other, {
      op: 'team.join',
      code: db.execute(owner, { op: 'invite', team: left.team, role: 'member' }),
    })
    await assert.rejects(ask(other, { ...left, thread: a.done.thread }), denied)
    assert.throws(() => db.state(owner, right.team), denied)
    grant(false)
    await assert.rejects(ask(other, { ...right, thread: b.done.thread }), /知识库|访问|失效/)
    assert.equal(
      db.state(other, right.team).team.services.some((s) => s.id === kb),
      false,
    )
    assert.deepEqual(
      db
        .state(owner, left.team)
        .team.services.find((s) => s.id === kb)
        ?.documents?.map((d) => d.id),
      [first],
    )
    assert.equal(db.runs(left.team).length, 1)
    assert.equal(db.runs(right.team).length, 1)
    t.diagnostic(
      'MIRA-EVIDENCE ' +
        JSON.stringify({
          test: 'two-teams',
          matchedReferences: [a, b].map((x) => x.done.text.match(/3194|8752/g)?.[0]),
          workers: [db.runs(left.team)[0], db.runs(right.team)[0]].map((row) => ({
            workspace: row.isolation?.worker,
            release: row.isolation?.state,
            tokens: row.tokens,
          })),
        }),
    )
  },
)

for (const reason of ['用户停止', '撤销授权', '上游失败', '等待超时'])
  test(reason + '后停止生成并回收工作区，不返回成功、不泄露异常信息', { timeout: 60000 }, async (t) => {
    const { db, other, owner, team, q, join } = space(t)
    join()
    const pool = sandbox(t)
    const events: any[] = []
    const stop = new AbortController()
    const gateway: Generate = async (g) => {
      if (reason === '用户停止') stop.abort()
      if (reason === '撤销授权') db.execute(owner, { op: 'member.remove', team, id: other })
      if (reason === '上游失败') throw new Error('synthetic-private-error-451')
      if (reason === '等待超时') events.push({ type: 'waiting' })
      await wait(15000, undefined, { signal: g.signal })
      return { text: '错误放行', tokens: 1 }
    }
    if (reason === '等待超时') await pool.health()
    const runtime = new Runtime(db, gateway, pool, reason === '等待超时' ? 5500 : 120000)
    await runtime.run(other, q, stop.signal, (e) => events.push(e))
    const r = db.runs(team)[0]
    assert.equal(r.status, reason === '用户停止' ? 'cancelled' : 'error')
    assert.ok(!runtime.busy(other))
    checkRun(r, false)
    assert.ok(!events.some((e) => e.type === 'done' || e.type === 'text'))
    assert.ok(!JSON.stringify([events, r]).includes('synthetic-private-error'))
    if (reason === '等待超时') {
      assert.match(r.error!, /运行超时/)
      assert.ok(events.some((e) => e.type === 'waiting') && r.ms >= 5400 && r.ms < 15000)
    }
  })

test('工作镜像不可用时在 MCP 和模型之前中止，不自动回落到无沙箱执行', { timeout: 45000 }, async (t) => {
  const { db, owner, team } = space(t)
  const pool = sandbox(t, 'opensandbox', 'sha256:' + digest(uid()))
  let called = false
  const runtime = new Runtime(
    db,
    async () => {
      called = true
      return { text: '', tokens: 0 }
    },
    pool,
  )
  const a = db.state(owner, team).team.agents[8]
  await runtime.run(
    owner,
    { team, id: a.id, mode: 'live', rev: 1, text: a.draft.starter },
    AbortSignal.timeout(30000),
    () => {},
  )
  const r = db.runs(team)[0]
  assert.ok(!called && !r.mcp.length && !pool.info().online)
  assert.equal(r.status, 'error')
  assert.equal(r.isolation?.state, 'failed')
})

for (const mode of ['docker', 'opensandbox'])
  test(
    mode + ' 执行期间异常关停 Web 进程，重启只回收本实例，操作不会重放',
    { timeout: 120000 },
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'mira-lost-'))
      const other = sandbox(t, 'docker')
      const different = {} as Run
      const held = await other.start(different, AbortSignal.timeout(100000), ok)
      const child = fork(new URL('./fixtures/interrupted.ts', import.meta.url), [dir, mode], {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TMPDIR: tmpdir(),
          MIRA_DOCKER_HOST: host,
          MIRA_MODEL_FILE: process.env.MIRA_MODEL_FILE,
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
        const db = new Store(join(dir, 'mira.sqlite'))
        recovered = makeRunner(dir, mode)!
        let replay = false
        const jobs = new Jobs(
          new Runtime(
            db,
            async () => {
              replay = true
              return { text: '', tokens: 0 }
            },
            recovered,
          ),
        )
        try {
          db.recoverInterruptedRuns()
          assert.equal(db.pendingCleanup().length, 1)
          jobs.startWorker()
          for (let n = 0; n < 8 && db.pendingCleanup().length; n++) {
            await recovered.restore(db)
            if (db.pendingCleanup().length) await wait(200)
          }
          assert.equal(db.pendingCleanup().length, 0)
          assert.equal(recovered.info().cleanup, 0)
          const run = db.runs(notice.team)[0]
          assert.equal(run.status, 'error')
          assert.equal(run.isolation?.recovered, true)
          assert.equal(run.isolation?.state, 'released')
          assert.ok(!workers().has(notice.worker))
          assert.ok(workers().has(different.isolation!.worker!))
          await wait(650)
          assert.equal(jobs.read(notice.user, notice.team, notice.job).status, 'paused')
          assert.equal(replay, false)
          assert.equal(db.runs(notice.team).length, 1)
        } finally {
          await jobs.close()
          db.db.close()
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
    },
  )

test('容量只有一个工作区时，第二个团队保持排队，释放后换全新容器运行', { timeout: 100000 }, async (t) => {
  const { db, owner, other, q, team } = space(t)
  const before = process.env.MIRA_SANDBOX_LIMIT
  process.env.MIRA_SANDBOX_LIMIT = '1'
  const pool = sandbox(t)
  if (before === undefined) delete process.env.MIRA_SANDBOX_LIMIT
  else process.env.MIRA_SANDBOX_LIMIT = before
  const state = db.state(other)
  const calls: string[] = []
  const runtime = new Runtime(
    db,
    async (g) => {
      calls.push(g.text)
      await wait(350, undefined, { signal: g.signal })
      return { text: g.text, tokens: 1 }
    },
    pool,
  )
  const jobs = new Jobs(runtime)
  const a = jobs.start(owner, { op: 'send', team, agent: q.id, v: q.rev, text: '先处理甲' })
  const b = jobs.start(other, {
    op: 'send',
    team: state.team.id,
    agent: state.team.agents[0].id,
    v: 1,
    text: '再处理乙',
  })
  try {
    jobs.startWorker()
    assert.equal(jobs.read(owner, team, a.id).status, 'running')
    assert.equal(jobs.read(other, state.team.id, b.id).status, 'queued')
    const until = Date.now() + 85000
    while (jobs.read(other, state.team.id, b.id).status !== 'done' && Date.now() < until) {
      assert.ok(pool.info().active <= 1)
      assert.ok(!db.runs(state.team.id).some((r) => r.status === 'error'))
      await wait(200)
    }
    assert.equal(jobs.read(owner, team, a.id).status, 'done')
    assert.equal(jobs.read(other, state.team.id, b.id).status, 'done')
    assert.deepEqual(calls, ['先处理甲', '再处理乙'])
    assert.notEqual(checkRun(db.runs(team)[0]), checkRun(db.runs(state.team.id)[0]))
  } finally {
    await jobs.close()
  }
})

test(
  '同一断网策略下 DSH 与 Codex 均能提出能力请求，收到反馈后在同一工作区继续',
  { timeout: 150000 },
  async (t) => {
    const pool = sandbox(t)
    const { standardEnvironment } = await import('@mira/domain/execution')
    for (const engine of ['dsh', 'codex'] as const) {
      const signal = AbortSignal.timeout(65000)
      const run = {} as Run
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
        (await import('@mira/domain/execution')).runtimeVersion[engine],
      )
      t.diagnostic(engine + ' · ' + checkRun(run) + ' · 2 轮')
    }
  },
)

async function settle(jobs: Jobs, user: string, team: string, id: string) {
  jobs.pump()
  const end = Date.now() + 115000
  while (Date.now() < end) {
    const item = jobs.read(user, team, id)
    if (!['running', 'queued'].includes(item.status)) return item
    await wait(55)
  }
  assert.fail('任务未按时结束')
}

test(
  '采购核对使用真实本机模型选择知识库和 MCP，审批后续办，覆盖四种环境组合及切回',
  { timeout: 375000 },
  async (t) => {
    const { db, team, owner, other, join } = space(t)
    const pool = sandbox(t)
    join()
    const { configureEnvironment } = await import('../../apps/api/src/modules/execution/environments.ts')
    const { standardEnvironment } = await import('@mira/domain/execution')
    const product = db.space(owner, team).team.services.find((s) => s.source === 'product')!
    db.execute(owner, {
      op: 'service.update',
      team,
      id: product.id,
      at: product.at,
      enabled: true,
      allowed: product.allowed,
      approval: true,
    })
    const id = String(db.execute(owner, { op: 'kb.create', scope: 'team', name: '采购制度', team }))
    db.execute(owner, {
      op: 'kb.save',
      team,
      id,
      name: '冷藏检查',
      content: '乳品到货复核编号为 3194，适用于商品 A01。乳品请核对商品编码与陈列分区。',
    })
    const kb = db.space(owner, team).team.services.find((s) => s.id === id)!
    const config = {
      ...emptyConfig('local'),
      name: '采购核对员',
      prompt:
        '你是采购核对员。先检索采购制度，找到乳品到货复核编号。再用商品资料查询用户提供的商品编码，核实名称和分区。两项都收到实际结果后，只回答复核编号、商品名称和分区。每次只查一项，不重复，不需要文件或补充。',
      execution: 'auto',
      services: [
        { id: kb.id, caps: kb.allowed },
        { id: product.id, caps: product.allowed },
      ],
    }
    const agent = String(db.execute(owner, { op: 'agent.save', team, config }))
    db.execute(owner, { op: 'agent.publish', team, id: agent, rev: 1, note: '采购复核', audience: 'team' })
    let revision = 1
    const used = new Set<string>()
    // Keep the published Agent, model and authorisations fixed. Change one component at a time.
    for (const [provider, engine] of [
      ['opensandbox', 'dsh'],
      ['opensandbox', 'codex'],
      ['opensandbox', 'dsh'],
      ['docker', 'dsh'],
      ['docker', 'codex'],
    ] as const) {
      await configureEnvironment(
        db,
        pool,
        owner,
        {
          ...standardEnvironment,
          op: 'save',
          team,
          revision: revision++,
          engine,
          allowTools: true,
          sandbox: provider,
        },
        () => {},
      )
      const turns: string[] = []
      const real: Generate = async (g) => {
        const out = await generate(g)
        turns.push(out.text)
        return out
      }
      let jobs = new Jobs(new Runtime(db, real, pool))
      try {
        const key = jobs.start(other, {
          op: 'send',
          team,
          agent,
          v: 1,
          text: '核对商品 A01。先查乳品到货复核编号，再查商品编码 A01 对应的名称、分区。两项都查到后直接回答。',
        })
        const hold = await settle(jobs, other, team, key.id)
        assert.equal(hold.status, 'approval', JSON.stringify([turns, hold.error]))
        assert.deepEqual(
          hold.progress?.steps.map((s) => s.status),
          ['done', 'review'],
        )
        assert.equal(hold.answer, '')
        assert.equal(pool.info().active, 0)
        const first = db.runs(team).find((r) => r.id === hold.runId)!
        assert.equal(first.status, 'waiting')
        assert.equal(first.calls, 2)
        const left = checkRun(first, false)
        const review = jobs.list(owner, { team, op: 'list' }).approvals.find((x) => x.id === key.id)!
          .actions![0]
        assert.deepEqual(review.arguments, { code: 'A01' })
        assert.ok(review.proof)
        await jobs.close()
        jobs = new Jobs(new Runtime(db, real, pool))
        const approve = { op: 'approve', team, id: key.id, proof: review.proof }
        assert.throws(() => jobs.update(owner, { ...approve, proof: 'changed' }), /审批内容/)
        jobs.update(owner, approve)
        assert.throws(() => jobs.update(owner, approve), /已处理/)
        const result = await settle(jobs, other, team, key.id)
        assert.equal(result.status, 'done', JSON.stringify([turns, result.error]))
        assert.match(result.answer, /3194/)
        assert.match(result.answer, /牛奶/)
        assert.match(result.answer, /乳品/)
        assert.equal(turns.length, 3)
        assert.equal(
          result.progress!.steps.filter((s) => s.kind === 'operation' && s.status === 'done').length,
          1,
        )
        assert.equal(result.evidence?.[0].origin?.library, id)
        const last = db.runs(team).find((r) => r.id === result.runId)!
        assert.equal(first.trace, last.trace)
        assert.equal(last.isolation?.engine, engine)
        const right = checkRun(last)
        assert.notEqual(right, left)
        const workers = [first, last].map((r) => ({
          workspace: r.isolation!.worker,
          release: r.isolation!.state,
          provider: r.isolation!.provider,
          engine: r.isolation!.engine,
          rounds: r.isolation!.rounds,
          tokens: r.tokens,
        }))
        assert.ok(workers.every((r) => r.provider === provider && r.engine === engine && r.tokens > 0))
        for (const workspace of [left, right]) {
          assert.ok(!used.has(workspace), '禁止跨任务复用工作区')
          used.add(workspace)
        }
        assert.equal(pool.info().active, 0)
        const item = jobs.list(other, { op: 'list', team, session: key.session }).items[0]
        assert.equal(item.progress, undefined)
        assert.deepEqual(
          item.actions?.map((a) => a.status),
          ['done', 'done'],
        )
        t.diagnostic(
          'MIRA-EVIDENCE ' +
            JSON.stringify({
              test: 'purchase-' + engine + '-' + revision,
              engine,
              model: config.model,
              turns: turns.length,
              receipts: result.progress!.steps.filter((s) => s.kind === 'operation' && s.status === 'done')
                .length,
              workers,
              active: pool.info().active,
              answer: result.answer.slice(0, 240),
            }),
        )
      } finally {
        await jobs.close()
      }
    }
  },
)

test(
  '受控通知使用真实 HTTP MCP，重开 SQLite 后核对原参数，拒绝自批、撤权和丢回执重发',
  { timeout: 215000 },
  async (t) => {
    const { createServer } = await import('node:http')
    const { discover } = await import('../../apps/api/src/modules/mcp/mcp.ts')
    const { standardEnvironment } = await import('@mira/domain/execution')
    const delivered: { to: string; key: string }[] = []
    let lose = false
    const previousEnv = process.env
    t.after(() => {
      process.env = previousEnv
    })
    const receiver = createServer(async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405).end()
        return
      }
      let data = ''
      for await (const chunk of req) data += chunk
      const body = JSON.parse(data)
      if (req.url === '/exchange') {
        res.setHeader('Content-Type', 'application/json')
        res.end(
          JSON.stringify({ audience: 'notify', expires_in: 60, access_token: 'fixture-sandbox-notify' }),
        )
        return
      }
      const rpc = (result: object) => {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }))
      }
      if (body.method === 'initialize')
        return rpc({
          protocolVersion: body.params.protocolVersion,
          serverInfo: { name: 'test-delivery', version: '1' },
          capabilities: { tools: {} },
        })
      if (body.method === 'tools/list')
        return rpc({
          tools: [
            {
              name: 'notify_test',
              description: '在内存中记录测试回执',
              inputSchema: {
                type: 'object',
                properties: { to: { type: 'string' }, body: { type: 'string' } },
                required: ['to', 'body'],
                additionalProperties: false,
              },
            },
          ],
        })
      if (body.method === 'tools/call') {
        delivered.push({ to: body.params.arguments.to, key: body.params._meta?.['mira.local/operationId'] })
        if (lose) {
          res.writeHead(503).end()
          return
        }
        return rpc({
          structuredContent: {
            status: 'done',
            receipt: 'ACK-417',
            to: body.params.arguments.to,
            operationId: body.params._meta?.['mira.local/operationId'],
          },
          content: [{ type: 'text', text: 'ACK-417' }],
        })
      }
      res.writeHead(202).end()
    })
    receiver.listen(0, '127.0.0.1')
    await once(receiver, 'listening')
    const addr = receiver.address()
    assert.ok(addr && typeof addr !== 'string')
    const base = 'http://127.0.0.1:' + addr.port
    process.env = {
      ...previousEnv,
      MIRA_BROKER_ROUTES: JSON.stringify({ notify: base + '/mcp' }),
      MIRA_BROKER_URL: base + '/exchange',
      MIRA_BROKER_KEY: 'test-only',
      MIRA_BROKER_ALLOW_LOCAL: '1',
    }
    const dir = mkdtempSync(join(tmpdir(), 'mira-approval-fixture-'))
    const file = join(dir, 'mira.sqlite')
    const pool = sandbox(t)
    let db = new Store(file)
    const owner = db.onboard().user,
      team = db.profile(owner).teams[0].id
    const user = db.onboard().user
    db.execute(user, { op: 'team.join', code: db.execute(owner, { op: 'invite', team, role: 'publisher' }) })
    const source = String(
      db.execute(owner, {
        team,
        op: 'connector.save',
        kind: 'mcp',
        name: '测试通知系统',
        target: 'notify',
        url: 'http://127.0.0.1:' + addr.port + '/mcp',
      }),
    )
    const service = await discover(team, source, db.registry.get(team, source), db.identity(owner, team))
    db.execute(owner, { team, op: 'service.add', source }, service)
    const cap = service.capabilities[0].id
    db.execute(owner, {
      op: 'service.update',
      id: service.id,
      team,
      at: service.at,
      enabled: true,
      allowed: [cap],
      approval: true,
    })
    const kb = String(db.execute(owner, { team, op: 'kb.create', scope: 'team', name: '交办制度' }))
    db.execute(owner, {
      team,
      op: 'kb.save',
      id: kb,
      name: '付款复核',
      content: '复核编号 119，要求先由采购组复核。',
    })
    const state = db.space(owner, team).team
    state.environments = [{ ...standardEnvironment, allowTools: true, allowExternal: true }]
    db.write(state)
    const library = state.services.find((s) => s.id === kb)!
    const config = {
      ...emptyConfig('local'),
      name: '交办提醒',
      prompt: '请先核对依据再申请测试操作',
      execution: 'auto',
      services: [
        { id: service.id, caps: [cap] },
        { id: kb, caps: library.allowed },
      ],
    }
    const agent = String(db.execute(owner, { op: 'agent.save', team, config }))
    db.execute(owner, { op: 'agent.publish', team, id: agent, note: '受控测试', audience: 'team', rev: 1 })
    const { businessApi } = await import('../../apps/api/src/modules/operations/operations.ts')
    await businessApi(db, owner, {
      team,
      op: 'rule',
      service: service.id,
      tool: cap,
      kind: 'write',
      enabled: true,
      agents: [agent],
      people: [user],
      approvers: [owner],
      until: Date.now() + 600000,
      fields: ['to', 'body'],
      scopeField: 'to',
      scopes: { [user]: ['采购部'] },
      results: ['receipt'],
      rev: 0,
      reason: '允许向采购部发送模拟通知',
    })
    const script: Generate = async (g) => {
      const text = g.text.includes('ACK-417')
        ? '收到回执 ACK-417'
        : g.text.includes('119')
          ? JSON.stringify({ action: 'call', id: 'T1', args: { to: '采购部', body: '请核对编号 119' } })
          : JSON.stringify({ action: 'call', id: 'K1', args: { query: '复核编号' } })
      return { text, tokens: 22 }
    }
    const worker = () => new Jobs(new Runtime(db, script, pool))
    let jobs = worker()
    const hold = async () => {
      const j = jobs.start(user, {
        team,
        op: 'send',
        agent,
        v: 1,
        text: '发起测试通知',
        files: [{ name: '个人.txt', text: '仅发起人可阅读' }],
      })
      const item = await settle(jobs, user, team, j.id)
      assert.equal(item.status, 'approval', item.error)
      assert.equal(pool.info().active, 0)
      const approval = jobs.list(owner, { team, op: 'list' }).approvals.find((a) => a.id === j.id)!
      assert.ok(!JSON.stringify(approval).includes('仅发起人可阅读'))
      assert.equal(approval.actions?.[0].arguments?.to, '采购部')
      return { op: 'approve', team, id: j.id, proof: approval.actions![0].proof }
    }
    try {
      const first = await hold()
      assert.equal(delivered.length, 0)
      const actionId = jobs.read(user, team, first.id).progress!.steps.at(-1)!.id
      await jobs.close()
      db.db.close()
      db = new Store(file)
      jobs = worker()
      assert.throws(() => jobs.update(user, first), /另一位/)
      assert.throws(() => jobs.update(owner, { ...first, args: { to: '新收件人' } }), /更改操作/)
      assert.throws(() => jobs.update(owner, { ...first, proof: '过期' }), /审批内容/)
      jobs.update(owner, first)
      const completed = await settle(jobs, user, team, first.id)
      assert.equal(completed.status, 'done', completed.error)
      assert.equal(completed.answer, '收到回执 ACK-417')
      assert.deepEqual(delivered, [{ to: '采购部', key: actionId }])
      const second = await hold()
      jobs.update(owner, { ...second, op: 'reject', reason: '收件人需要变更' })
      assert.throws(() => jobs.update(user, { ...second, op: 'retry' }), /人工核对/)
      assert.equal(delivered.length, 1)
      const third = await hold()
      lose = true
      jobs.update(owner, third)
      const failed = await settle(jobs, user, team, third.id)
      assert.equal(failed.status, 'error')
      assert.equal(failed.progress?.steps.at(-1)?.status, 'uncertain')
      assert.throws(() => jobs.update(user, { ...third, op: 'retry' }), /人工核对/)
      assert.equal(delivered.length, 2)
      assert.notEqual(delivered[0].key, delivered[1].key)
      // Changing the runtime is allowed for future work. Removing permission must invalidate a pending operation permanently.
      const withdrawn = await hold()
      const toggleTools = (allowTools: boolean) => {
        const updated = db.space(owner, team).team
        const env = updated.environments![0]
        env.allowTools = allowTools
        env.revision++
        db.write(updated)
        jobs.pump()
      }
      toggleTools(false)
      const expired = jobs.read(user, team, withdrawn.id)
      assert.equal(expired.status, 'error')
      assert.match(expired.error || '', /后续步骤已停止/)
      const step = jobs.list(user, { op: 'list', team, session: expired.session }).items[0].actions!.at(-1)!
      assert.equal(step.status, 'expired')
      assert.equal(step.proof, undefined)
      assert.equal(step.arguments, undefined)
      assert.ok(!jobs.list(owner, { op: 'list', team }).approvals.some((a) => a.id === withdrawn.id))
      toggleTools(true)
      assert.throws(() => jobs.update(owner, withdrawn), /已处理/)
      assert.throws(() => jobs.update(user, { ...withdrawn, op: 'retry' }), /人工核对/)
      assert.equal(delivered.length, 2)
      const fourth = await hold()
      db.execute(owner, {
        op: 'kb.policy',
        team,
        id: kb,
        revision: 0,
        at: library.at,
        scope: 'selected',
        grants: [{ id: owner, level: 'read' }],
      })
      assert.throws(
        () => jobs.update(owner, fourth),
        (e: unknown) => e instanceof AppError && e.status === 403,
      )
      assert.ok(!jobs.list(owner, { op: 'list', team }).approvals.some((a) => a.id === fourth.id))
      jobs.pump()
      assert.equal(delivered.length, 2)
      assert.equal(jobs.list(user, { team, session: completed.session, op: 'list' }).items[0].withheld, true)
      assert.equal(pool.info().active, 0)
      assert.ok(db.runs(team).every((r) => r.isolation?.state === 'released'))
    } finally {
      await jobs.close()
      db.db.close()
      await new Promise<void>((resolve) => receiver.close(() => resolve()))
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

test(
  '本地流程的必审子任务暂停、跨引擎续办与单独取消，父子分别回收且不共享附加材料',
  { timeout: 185000 },
  async (t) => {
    const { standardEnvironment } = await import('@mira/domain/execution')
    const { db, owner, team } = space(t)
    const pool = sandbox(t)
    const state = db.space(owner, team).team
    state.environments = [
      standardEnvironment,
      { ...standardEnvironment, id: 'review', name: '复核环境', engine: 'codex' },
    ]
    db.write(state)
    function publish(name: string, cfg: object) {
      const id = String(
        db.execute(owner, {
          op: 'agent.save',
          team,
          config: { ...emptyConfig('local'), name, prompt: name, ...cfg },
        }),
      )
      db.execute(owner, { op: 'agent.publish', team, id, rev: 1, audience: 'team', note: '复核' })
      return id
    }
    const child = publish('法务复核员', { environment: 'review', execution: 'auto' })
    const agent = publish('主办员', {
      execution: 'flow',
      links: [{ id: child, v: 1, brief: '核对指定合同编号' }],
    })
    const optional = publish('自主主办员', {
      execution: 'auto',
      links: [{ id: child, v: 1, brief: '核对指定合同编号' }],
    })
    const observed: string[] = []
    let block = false,
      rootCalls = 0
    const jobs = new Jobs(
      new Runtime(
        db,
        async (g) => {
          let text = ''
          if (g.system.includes('角色：法务复核员')) {
            observed.push(JSON.stringify([g.text, g.system, g.history]))
            if (block) await wait(25000, undefined, { signal: g.signal })
            text = g.text.includes('PO-092')
              ? '复核已完成 PO-092'
              : '{"action":"call","id":"Q1","args":{"question":"请补充合同编号"}}'
          } else if (g.system.includes('角色：自主主办员')) {
            text = g.text.includes('已取消')
              ? '协作已取消，无复核结论'
              : '{"action":"call","id":"A1","args":{"task":"核对甲合同"}}'
          } else {
            rootCalls++
            text = g.system.includes('复核已完成 PO-092') ? '汇总成功' : '缺少复核'
          }
          return { text, tokens: 8 }
        },
        pool,
      ),
    )
    t.after(() => jobs.close())
    const submit = (id = agent) =>
      jobs.start(owner, {
        team,
        op: 'send',
        agent: id,
        v: 1,
        text: '只办理甲合同，保密备注 ZW123',
        files: [{ name: '私有文档.txt', text: '本机文件不转交 RRR' }],
      })
    const key = submit()
    const held = await settle(jobs, owner, team, key.id)
    assert.equal(held.status, 'paused', held.error)
    assert.equal(rootCalls, 0)
    assert.equal(held.progress?.steps[1].parent, held.progress?.steps[0].id)
    assert.equal(pool.info().active, 0)
    assert.equal(new Set(db.runs(team).map((r) => checkRun(r, false))).size, 2)
    assert.throws(() => jobs.update(owner, { op: 'resume', team, id: key.id }), /请输入/)
    jobs.update(owner, { op: 'resume', team, id: key.id, feedback: 'PO-092' })
    const finish = await settle(jobs, owner, team, key.id)
    assert.equal(finish.status, 'done', finish.error)
    assert.equal(finish.answer, '汇总成功')
    assert.equal(rootCalls, 1)
    assert.ok(!observed.join(' ').includes('RRR'))
    const records = db.runs(team).filter((r) => r.job === key.id)
    assert.equal(new Set(records.map((r) => r.trace)).size, 1)
    assert.equal(new Set(records.map((r) => r.isolation?.worker)).size, 4)
    assert.ok(
      records.every(
        (r) => r.isolation?.state === 'released' && r.isolation.engine === (r.parent ? 'codex' : 'dsh'),
      ),
    )
    assert.deepEqual(
      finish.progress?.steps.map((s) => s.status),
      ['done', 'done'],
    )
    block = true
    for (const id of [agent, optional]) {
      const index = observed.length
      const job = submit(id)
      jobs.pump()
      const end = Date.now() + 40000
      while (observed.length === index && Date.now() < end) {
        const item = jobs.read(owner, team, job.id)
        assert.equal(item.status, 'running', item.error)
        await wait(45)
      }
      assert.equal(observed.length, index + 1)
      assert.equal(pool.info().active, 2)
      const childStep = jobs.read(owner, team, job.id).progress!.steps[0]
      assert.ok(childStep.runId)
      const task = jobs.task(owner, { op: 'task', team, id: job.id, task: childStep.id }) as any
      assert.equal(task.status.state, 'TASK_STATE_WORKING')
      jobs.update(owner, { team, id: job.id, task: childStep.id, op: 'cancelChild' })
      const result = await settle(jobs, owner, team, job.id)
      assert.equal(result.status, id === agent ? 'error' : 'done', result.error)
      assert.equal(result.progress?.steps[0].status, 'cancelled')
      assert.equal(pool.info().active, 0)
      assert.equal(rootCalls, 1)
      if (id === optional) {
        assert.equal(result.answer, '协作已取消，无复核结论')
        assert.doesNotMatch(observed[index], /ZW123|RRR/)
      } else assert.match(result.error!, /子任务已取消/)
    }
  },
)

test('自主执行中暂停续办，技能、文稿和经验建议均保留出处且撤权后不可读取', { timeout: 145000 }, async (t) => {
  const { db, team, owner } = space(t)
  const pool = sandbox(t)
  const id = String(db.execute(owner, { op: 'kb.create', scope: 'team', team, name: '工作记录' }))
  db.execute(owner, {
    team,
    op: 'kb.save',
    id,
    name: '账期规则',
    content: '应在周三核对账期本金，业务码 JD142。',
  })
  const state = db.space(owner, team).team
  const library = state.services.find((s) => s.id === id)!
  const skill = state.skills.find((s) => s.scope === 'team' && s.enabled)!
  const config = {
    ...emptyConfig('local'),
    name: '核对员',
    prompt: '检查账期',
    execution: 'auto',
    skills: [{ id: skill.id, v: 1 }],
    services: [{ id, caps: library.allowed }],
  }
  const { standardEnvironment } = await import('@mira/domain/execution')
  state.environments = [{ ...standardEnvironment, steps: 8 }]
  db.write(state)
  const agent = String(db.execute(owner, { op: 'agent.save', team, config }))
  db.execute(owner, { op: 'agent.publish', team, id: agent, rev: 1, note: '核验', audience: 'team' })
  let calls = 0,
    trial = true
  const jobs = new Jobs(
    new Runtime(
      db,
      async (g) => {
        if (trial) return { text: '交接事项已核对，待人工确认。', tokens: 5 }
        calls++
        if (calls === 2) await wait(30000, undefined, { signal: g.signal })
        const request = (id: string, args = {}) => JSON.stringify({ action: 'call', id, args })
        const values = [
          request('S1'),
          '',
          request('K1', { query: '账期' }),
          request('F1', { name: '草案.md', text: '依据 JD142 复核' }),
          request('M1', { text: '账期 JD142 每周三复核' }),
          '核对完成 JD142',
        ]
        if (calls === 3 && !g.system.includes('最新版本')) throw new Error('未收到补充')
        return { text: values[calls - 1], tokens: 10 }
      },
      pool,
    ),
  )
  t.after(() => jobs.close())
  const staff = (
    jobs.staff.handle(owner, {
      team,
      op: 'profile',
      stamp: db.state(owner, team).staffStamp,
      name: '账期助理',
      department: '财务',
      title: '核对员',
      duties: '复核',
      manager: owner,
      agents: [agent],
    }) as { id: string }
  ).id
  await confirmEmployeeTrial(
    (x) => jobs.staff.handle(owner, { team, ...x }),
    staff,
    agent,
    () => jobs.pump(),
  )
  trial = false
  jobs.staff.handle(owner, { team, op: 'status', staff, status: 'active', rev: 1 })
  const c = (
    jobs.staff.handle(owner, {
      op: 'create',
      team,
      staff,
      agent,
      title: '核对账期',
      text: '核对业务',
      lane: 'post',
      nonce: uid(),
      deadline: Date.now() + 600000,
    }) as { id: string }
  ).id
  const detail = () =>
    jobs.staff.handle(owner, { team, staff, id: c, op: 'detail' }) as import('@mira/domain/staff').CaseDetail
  const board = () =>
    jobs.staff.handle(owner, { team, staff, op: 'board' }) as import('@mira/domain/staff').StaffBoard
  const job = detail().job!
  jobs.pump()
  const end = Date.now() + 27000
  while (calls < 2 && Date.now() < end) {
    assert.equal(detail().jobStatus, 'running', detail().outputs[0].error)
    await wait(50)
  }
  assert.equal(calls, 2)
  jobs.update(owner, { op: 'pause', team, id: job })
  while (jobs.runtime.busy(staff) && Date.now() < end) await wait(60)
  assert.equal(detail().jobStatus, 'paused')
  assert.equal(pool.info().active, 0)
  jobs.update(owner, { op: 'resume', team, id: job, feedback: '请按最新版本' })
  const complete = await settle(jobs, staff, team, job)
  assert.equal(complete.status, 'done', complete.error)
  const output = detail().outputs[0]
  assert.equal(detail().status, 'review')
  assert.deepEqual(
    output.actions?.map((s) => s.kind),
    ['skill', 'library', 'file', 'memory'],
  )
  assert.equal(output.suggestion, '账期 JD142 每周三复核')
  const artifact = { op: 'artifact', team, id: job, index: 0 }
  const { exportPolicyApi } = await import('../../apps/api/src/modules/governance/export-policy.ts')
  assert.throws(() => jobs.artifact(owner, artifact), /导出权限/)
  exportPolicyApi(jobs.store, owner, {
    team,
    op: 'save',
    rev: 0,
    person: owner,
    agent,
    kinds: ['artifact'],
    until: Date.now() + 3600000,
    reason: '试岗通过后允许主管下载本次核对文稿',
  })
  assert.equal(jobs.artifact(owner, artifact).text, '依据 JD142 复核')
  assert.equal(board().memories.length, 0)
  jobs.staff.handle(owner, {
    team,
    staff,
    op: 'remember',
    lane: 'post',
    fromCase: c,
    fromJob: job,
    text: output.suggestion,
  })
  assert.equal(board().memories.length, 1)
  db.execute(owner, {
    team,
    op: 'kb.policy',
    id,
    scope: 'selected',
    at: library.at,
    revision: 0,
    grants: [{ id: owner, level: 'read' }],
  })
  assert.throws(() => jobs.artifact(owner, artifact))
  assert.equal(board().memories.length, 0)
  assert.doesNotMatch(JSON.stringify(detail()), /JD142/)
  assert.equal(pool.info().active, 0)
})

test(
  '流程可要求第二人核对协作意见，未批准前不执行后续步骤，续办不重复调用协作者',
  { timeout: 110000 },
  async (t) => {
    const { db, owner, other, team, join } = space(t)
    join()
    const pool = sandbox(t)
    function publish(name: string, cfg: object) {
      const id = String(
        db.execute(owner, {
          op: 'agent.save',
          team,
          config: { ...emptyConfig('local'), name, prompt: name, ...cfg },
        }),
      )
      db.execute(owner, { op: 'agent.publish', team, id, rev: 1, audience: 'team', note: '协作复核' })
      return id
    }
    const legal = publish('条款核对', {})
    const agent = publish('采购主办', {
      execution: 'flow',
      links: [{ id: legal, v: 1, brief: '判定有无复核意见', review: true }],
    })
    let peer = 0,
      primary = 0
    const jobs = new Jobs(
      new Runtime(
        db,
        async (g) => {
          if (g.system.includes('角色：条款核对')) {
            peer++
            return {
              text: '补充第 17 条的履约说明后再提交。' + '逐项核对'.repeat(612) + '暂缓采购',
              tokens: 1500,
            }
          }
          primary++
          assert.match(g.system, /第 17 条/)
          assert.match(g.system, /暂缓采购/)
          return { text: '已按意见整理清单', tokens: 6 }
        },
        pool,
      ),
    )
    t.after(() => jobs.close())
    for (const approve of [false, true]) {
      const task = jobs.start(other, {
        op: 'send',
        agent,
        v: 1,
        team,
        text: '核对合同',
        files: [{ name: '私有.txt', text: '私人备注 FF93' }],
      })
      const held = await settle(jobs, other, team, task.id)
      assert.equal(held.status, 'approval', held.error)
      assert.equal(primary, 0)
      assert.equal(pool.info().active, 0)
      const review = jobs.list(owner, { op: 'list', team }).approvals.find((j) => j.id === task.id)
        ?.actions?.[0]
      assert.equal(review?.kind, 'review')
      assert.match(String(review?.arguments?.['协作意见']), /第 17 条/)
      assert.ok(String(review?.arguments?.['协作意见']).indexOf('暂缓采购') > 2400)
      assert.doesNotMatch(JSON.stringify(review), /私人备注|FF93/)
      const req = {
        team,
        op: approve ? 'approve' : 'reject',
        id: task.id,
        proof: review!.proof,
        reason: '按意见办理',
      }
      assert.throws(() => jobs.update(owner, { ...req, proof: '旧意见' }), /审批内容/)
      jobs.update(owner, req)
      const finished = await settle(jobs, other, team, task.id)
      assert.equal(finished.status, approve ? 'done' : 'rejected', finished.error)
      assert.equal(primary, approve ? 1 : 0)
      assert.equal(peer, approve ? 2 : 1)
      if (!approve)
        assert.throws(() => jobs.update(other, { op: 'retry', team, id: task.id }), /不能自动重试/)
    }
    assert.ok(db.runs(team).every((r) => r.isolation?.state === 'released'))
  },
)

test('未授权请求、重复请求、轮次上限、团队限额与生成中撤权都会停止且回收', { timeout: 155000 }, async (t) => {
  const { db, owner, other, team, join } = space(t)
  join()
  const pool = sandbox(t)
  const lib = String(db.execute(owner, { op: 'kb.create', scope: 'team', team, name: '复核依据' }))
  db.execute(owner, { op: 'kb.save', team, id: lib, name: '检查表', content: '班次编号为 XTX829。' })
  const state = db.space(owner, team).team
  const kb = state.services.find((s) => s.id === lib)!
  const { standardEnvironment } = await import('@mira/domain/execution')
  state.environments = [
    standardEnvironment,
    { ...standardEnvironment, id: 'limited', name: '仅两轮', steps: 2 },
  ]
  db.write(state)
  function publish(name: string, environment?: string) {
    const config = {
      ...emptyConfig('local'),
      name,
      prompt: '班次复核',
      execution: 'auto',
      environment,
      services: [{ id: kb.id, caps: kb.allowed }],
    }
    const id = String(db.execute(owner, { op: 'agent.save', team, config }))
    db.execute(owner, { op: 'agent.publish', team, id, rev: 1, audience: 'team', note: '权限测试' })
    return id
  }
  const agent = publish('班次复核')
  const limited = publish('简短任务', 'limited')
  let kind = '',
    n = 0
  const jobs = new Jobs(
    new Runtime(
      db,
      async (g) => {
        n++
        if (kind === 'forbidden') return { text: '{"action":"call","id":"T9","args":{}}', tokens: 6 }
        if (kind === 'revoke' && n === 2) {
          assert.match(g.text, /XTX829/)
          db.execute(owner, {
            team,
            op: 'kb.policy',
            id: lib,
            scope: 'selected',
            at: kb.at,
            revision: 0,
            grants: [{ id: owner, level: 'read' }],
          })
          await wait(5500, undefined, { signal: g.signal })
          assert.fail('撤权后应及时停止等待中的模型')
        }
        return { text: '{"action":"call","id":"K1","args":{"query":"班次编号"}}', tokens: 6 }
      },
      pool,
    ),
  )
  t.after(() => jobs.close())
  const send = () =>
    jobs.start(other, {
      op: 'send',
      team,
      agent: kind === 'limit' ? limited : agent,
      v: 1,
      text: '班次编号是什么？',
    })
  for (const [label, error, expected] of [
    ['forbidden', /未授权/, 1],
    ['repeat', /重复/, 2],
    ['limit', /轮次上限/, 2],
    ['budget', /额度|上限/, 1],
  ] as const) {
    kind = label
    n = 0
    if (kind === 'budget')
      db.execute(owner, { op: 'team.update', team, name: state.name, budget: db.today(team) + 1 })
    const job = await settle(jobs, other, team, send().id)
    assert.equal(job.status, 'error', kind + job.error)
    assert.match(job.error || '', error)
    assert.equal(n, expected)
    assert.equal(job.answer, '')
    assert.ok(!job.progress?.steps.some((s) => s.kind === 'operation'))
    assert.equal(pool.info().active, 0)
  }
  assert.equal(db.today(team), 6)
  db.execute(owner, { op: 'team.update', team, name: state.name, budget: state.budget })
  kind = 'revoke'
  n = 0
  const task = send()
  jobs.pump()
  const deadline = Date.now() + 30000
  while ((n !== 2 || pool.info().active || jobs.runtime.busy(other)) && Date.now() < deadline) await wait(60)
  assert.equal(n, 2)
  assert.equal(pool.info().active, 0)
  assert.throws(() => jobs.read(other, team, task.id), /撤权/)
  const all = jobs.list(other, { op: 'list', team, session: task.session })
  assert.ok(all.items[0].withheld)
  assert.doesNotMatch(JSON.stringify(all), /XTX829/)
  assert.equal(db.runs(team).filter((r) => r.job === task.id)[0].status, 'error')
  assert.ok(db.runs(team).every((r) => r.isolation?.state === 'released'))
})

test('交办的子 Agent 只能申请父子共同绑定的 MCP 操作', { timeout: 100000 }, async (t) => {
  const { db, owner, team } = space(t)
  const pool = sandbox(t)
  const { standardEnvironment } = await import('@mira/domain/execution')
  const state = db.space(owner, team).team
  state.environments = [{ ...standardEnvironment, allowTools: true }]
  db.write(state)
  const product = state.services.find((s) => s.source === 'product')!
  const services = [{ id: product.id, caps: product.allowed }]
  function publish(name: string, cfg: object) {
    const id = String(
      db.execute(owner, {
        op: 'agent.save',
        team,
        config: { ...emptyConfig('local'), name, prompt: name, ...cfg },
      }),
    )
    db.execute(owner, { op: 'agent.publish', team, id, rev: 1, audience: 'team', note: '操作边界' })
    return id
  }
  const child = publish('商品协作者', { execution: 'auto', services })
  const links = [{ id: child, v: 1, brief: '核对商品信息' }]
  let allowed = false
  const jobs = new Jobs(
    new Runtime(
      db,
      async (g) => {
        if (g.system.includes('角色：商品协作者')) {
          if (g.text.includes('牛奶')) return { text: '商品是牛奶', tokens: 5 }
          assert.equal(g.system.includes('"id":"T1"'), allowed)
          return { text: '{"action":"call","id":"T1","args":{"code":"A01"}}', tokens: 5 }
        }
        return { text: '核对成功', tokens: 5 }
      },
      pool,
    ),
  )
  t.after(() => jobs.close())
  for (allowed of [false, true]) {
    const agent = publish(allowed ? '有共同授权' : '无共同授权', {
      execution: 'flow',
      links,
      services: allowed ? services : [],
    })
    const task = jobs.start(owner, { op: 'send', team, agent, v: 1, text: '核对 A01' })
    const result = await settle(jobs, owner, team, task.id)
    assert.equal(result.status, allowed ? 'done' : 'error', result.error)
    if (!allowed) assert.match(result.error || '', /未授权/)
    assert.equal(result.progress?.steps.filter((s) => s.kind === 'operation').length, allowed ? 1 : 0)
    assert.equal(pool.info().active, 0)
  }
})

test('撤权后待补充问题不能从任务摘要、会话列表或旧轮询中读回', { timeout: 85000 }, async (t) => {
  const { db, team, owner, other, join } = space(t)
  join()
  const pool = sandbox(t)
  const id = String(db.execute(owner, { op: 'kb.create', scope: 'team', team, name: '交付范围' }))
  db.execute(owner, {
    team,
    op: 'kb.save',
    id,
    name: '交接单',
    content: '单位仓位编号 JF891，仅同组成员可见。',
  })
  const library = db.space(owner, team).team.services.find((s) => s.id === id)!
  const config = {
    ...emptyConfig('local'),
    name: '交接复核员',
    prompt: '根据交接单找仓位。',
    execution: 'auto',
    services: [{ id, caps: library.allowed }],
  }
  const agent = String(db.execute(owner, { op: 'agent.save', team, config }))
  db.execute(owner, { op: 'agent.publish', team, id: agent, rev: 1, note: '核对仓位', audience: 'team' })
  let calls = 0
  const jobs = new Jobs(
    new Runtime(
      db,
      async (g) => {
        calls++
        const request = (id: string, args: object) => JSON.stringify({ action: 'call', id, args })
        if (calls === 1) return { text: request('K1', { query: '仓位' }), tokens: 12 }
        assert.match(g.text, /JF891/)
        return { text: request('Q1', { question: '请补充 JF891 仓位的交接日期' }), tokens: 18 }
      },
      pool,
    ),
  )
  t.after(() => jobs.close())
  const task = jobs.start(other, { team, op: 'send', agent, v: 1, text: '核对仓位' })
  const paused = await settle(jobs, other, team, task.id)
  assert.equal(paused.status, 'paused', paused.error)
  assert.equal(pool.info().active, 0)
  const snapshot = () => jobs.list(other, { team, op: 'list', session: task.session })
  const previous = snapshot()
  assert.match(previous.items[0].error || '', /JF891/)
  db.execute(owner, {
    team,
    op: 'kb.policy',
    id,
    scope: 'selected',
    at: library.at,
    revision: 0,
    grants: [{ id: owner, level: 'read' }],
  })
  assert.throws(() => jobs.read(other, team, task.id))
  assert.throws(() => jobs.update(other, { team, op: 'resume', id: task.id, feedback: '明天' }))
  const now = snapshot()
  assert.equal(now.items[0].withheld, true)
  assert.doesNotMatch(JSON.stringify(now), /JF891/)
  assert.equal(now.jobs.find((j) => j.id === task.id)?.error, now.items[0].error)
  const { itemRevision } = await import('@mira/domain/web')
  const delta = jobs.list(other, {
    team,
    op: 'list',
    session: task.session,
    known: { [task.id]: itemRevision(previous.items[0]) },
  })
  assert.equal(delta.items[0].withheld, true)
  assert.doesNotMatch(JSON.stringify(delta), /JF891/)
  assert.equal(calls, 2)
})

test(
  '查询型 Agent 在真实沙箱内拒绝无结果的生成，父子必须独立查询，流程复核不得跳过',
  { timeout: 130000 },
  async (t) => {
    const { db, owner, team, q } = space(t)
    const pool = sandbox(t)
    const { standardEnvironment } = await import('@mira/domain/execution')
    const state = db.space(owner, team).team
    state.environments = [{ ...standardEnvironment, allowTools: true }]
    db.write(state)
    const product = state.services.find((s) => s.source === 'product')!
    const services = [{ id: product.id, caps: product.allowed }]
    function publish(name: string, options: object = {}) {
      const id = String(
        db.execute(owner, {
          op: 'agent.save',
          team,
          config: {
            ...emptyConfig('local'),
            name,
            prompt: name,
            services,
            execution: 'auto',
            requireLookup: true,
            delivery: 'stream',
            ...options,
          },
        }),
      )
      db.execute(owner, { op: 'agent.publish', team, id, rev: 1, audience: 'team', note: '独立查询' })
      return id
    }
    let query = false
    let generated = 0
    const runtime = new Runtime(
      db,
      async (g) => {
        generated++
        if (!query) {
          g.emit('未经查询的库存 100 斤')
          return { text: '未经查询的库存 100 斤', tokens: 10 }
        }
        if (!g.text.includes('抽纸'))
          return { text: '{"action":"call","id":"T1","args":{"code":"A02"}}', tokens: 6 }
        return { text: '核实为抽纸', tokens: 4 }
      },
      pool,
    )
    const auto = publish('商品核实')
    const events: any[] = []
    await runtime.run(owner, { ...q, id: auto, text: '核对商品 A02' }, new AbortController().signal, (e) =>
      events.push(e),
    )
    assert.equal(generated, 1)
    assert.equal(events.at(-1).type, 'error')
    assert.match(events.at(-1).message, /没有取得查询依据/)
    assert.doesNotMatch(JSON.stringify(events), /100 斤/)
    assert.equal(pool.info().active, 0)
    const jobs = new Jobs(runtime)
    t.after(() => jobs.close())
    async function invoke(agent: string) {
      const job = jobs.start(owner, { op: 'send', team, agent, v: 1, text: '核对商品 A02' })
      return settle(jobs, owner, team, job.id)
    }
    query = true
    const fixed = publish('只能手动查询', { execution: 'answer' })
    const review = publish('顺序复核', {
      execution: 'flow',
      links: [{ id: fixed, v: 1, brief: '复核商品', review: true }],
    })
    const blocked = await invoke(review)
    assert.equal(blocked.status, 'error', blocked.error)
    assert.match(blocked.error || '', /未取得独立查询结果/)
    assert.ok(!blocked.progress?.steps.some((s) => s.kind === 'review'))
    assert.equal(generated, 1)
    const parent = publish('共同核对', { execution: 'flow', links: [{ id: auto, v: 1, brief: '核对商品' }] })
    const pair = await invoke(parent)
    assert.equal(pair.status, 'done', pair.error)
    assert.match(pair.answer, /抽纸/)
    const operations = pair.progress!.steps.filter((s) => s.kind === 'operation')
    assert.equal(operations.length, 2)
    assert.equal(new Set(operations.map((s) => s.route)).size, 2)
    assert.equal(pair.collaborators?.[0].text, '核实为抽纸')
    assert.ok(db.runs(team).every((r) => r.isolation?.state === 'released'))
    assert.equal(pool.info().active, 0)
  },
)
