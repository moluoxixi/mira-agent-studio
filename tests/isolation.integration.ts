import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, fork } from 'node:child_process'
import { once } from 'node:events'
import { Jobs } from '../server/jobs.ts'
import { acquireInstance } from '../server/instance.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { emptyConfig, type ChatRequest, type Run } from '../shared/types.ts'
import { makeRunner, localDocker } from '../server/controller.ts'
import { dockerEnv } from '../server/sandbox.ts'
import { AppError, digest, uid } from '../server/core.ts'
import { Runtime } from '../server/runtime.ts'
import { Store } from '../server/store.ts'
import { generate, unload, type Generate } from '../server/models.ts'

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
  '两个团队并发请求真实 Qwen，使用同名知识库和 Agent，召回、会话、授权和运行记录相互隔离',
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
    const setup = (user: string, number: string) => {
      const team = db.profile(user).teams[1].id
      const kb = String(db.execute(user, { op: 'kb.create', team, name: '排班制度' }))
      db.execute(user, {
        op: 'kb.save',
        team,
        id: kb,
        name: '交接规则',
        content: '早班交接的核对编号为 ' + number + '，交接时请核对该编号。',
      })
      const s = db.state(user, team).team.services.find((x) => x.id === kb)!
      const config = {
        ...emptyConfig('local'),
        name: '交接核对员',
        prompt: '从交接规则中抄写核对编号，保留原文数字。',
        services: [{ id: kb, caps: s.allowed }],
      }
      const id = String(db.execute(user, { op: 'agent.save', team, config }))
      db.execute(user, { op: 'agent.publish', team, id, rev: 1, note: '试用', audience: 'team' })
      return { team, id, mode: 'live', rev: 1, text: '早班交接的核对编号是多少？' } as const
    }
    const left = setup(owner, '3194'),
      right = setup(other, '8752')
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
