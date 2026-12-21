import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { uid } from '../../../src/domain/core.ts'
import { type CaseDetail, type StaffBoard } from '@mira/domain/staff'
import type { Action } from '@mira/domain/types'
import type { StaffHandover } from '@mira/contracts/staff'
import { confirmEmployeeTrial } from '../../../../../tests/helpers/employee-trial.ts'
import { denied } from '../../helpers/employees.ts'

test('本地 SQLite 冷启动恢复待办和记忆，服务中断的任务停在人工核对，不重复执行', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-staff-restart-'))
  t.diagnostic('本用例隔离目录 ' + dir)
  const file = join(dir, 'restart.sqlite')
  const open = () =>
    new Store(file, () => [{ id: 'local', name: 'test', provider: 'local', context: 8192, ready: true }])
  let db = open()
  let started!: () => void
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })
  let jobs = new Jobs(
    new Runtime(db, async (g) => {
      started()
      await new Promise<void>((resolve) =>
        g.signal.addEventListener('abort', () => resolve(), { once: true }),
      )
      return { text: '已停止', tokens: 1 }
    }),
  )
  t.after(async () => {
    await jobs.close()
    if (db.db.isOpen) db.db.close()
    rmSync(dir, { recursive: true })
    t.diagnostic('已清理 ' + dir)
  })
  const { user } = db.onboard()
  const team = db.state(user).team.id
  const publisher = db.onboard().user
  db.execute(publisher, {
    op: 'team.join',
    team,
    code: db.execute(user, { op: 'invite', team, role: 'publisher' }),
  })
  const state = db.state(user)
  const agent = state.team.agents[0].id
  const call = (x: Action) => jobs.staff.handle(user, { ...x, team })
  const { id: staff } = call({
    op: 'profile',
    stamp: state.staffStamp,
    name: '小勤',
    department: '运营',
    title: '交接',
    duties: '核对',
    manager: user,
    agents: [agent],
  }) as { id: string }
  call({ op: 'remember', staff, lane: 'post', text: '交接要点' })
  const request = {
    op: 'create',
    lane: 'post',
    staff,
    title: '待核对订单',
    text: '核对第一项',
    agent,
    nonce: 'same',
    deadline: Date.now() + 600000,
  }
  const { id } = call(request) as { id: string }
  const next = { ...request, text: '核对第二项', nonce: 'pending', approval: true }
  const { id: pending } = call(next) as { id: string }
  jobs.pump()
  await ready
  await jobs.close()
  db.db.close()
  db = open()
  let calls = 0
  jobs = new Jobs(
    new Runtime(db, async () => {
      calls++
      return { text: '异常重放', tokens: 2 }
    }),
  )
  jobs.startWorker()
  const detail = call({ op: 'detail', staff, id }) as CaseDetail
  assert.equal(detail.status, 'failed')
  assert.equal(detail.outputs[0].status, 'paused')
  assert.deepEqual(call(request), { id })
  assert.deepEqual(call(next), { id: pending })
  const board = call({ op: 'board', staff }) as StaffBoard
  assert.equal(board.memories[0].text, '交接要点')
  assert.equal(board.trials?.length, 2)
  assert.equal(board.trials?.find((c) => c.id === pending)?.jobStatus, 'approval')
  assert.equal(db.runs(team).length, 1)
  assert.equal(calls, 0)
})

test('试岗确认与交接授权跨 SQLite 冷启动保留，草稿修订不改变已发布岗位能力', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-employee-handover-'))
  t.diagnostic('本用例隔离目录 ' + dir)
  const file = join(dir, 'staff.sqlite')
  const open = () =>
    new Store(file, () => [{ id: 'local', name: '测试模型', provider: 'local', ready: true, context: 8192 }])
  const worker = (db: Store) =>
    new Jobs(new Runtime(db, async (g) => ({ text: '已完成本工号的核验 ' + g.text, tokens: 5 })))
  let db = open(),
    jobs = worker(db)
  const restart = async () => {
    await jobs.close()
    db.db.close()
    db = open()
    jobs = worker(db)
  }
  try {
    const { user } = db.onboard()
    const state = db.state(user),
      team = state.team.id,
      a = state.team.agents[0]
    const next = db.onboard().user
    db.execute(next, {
      team,
      op: 'team.join',
      code: db.execute(user, { team, op: 'invite', role: 'member' }),
    })
    const call = (x: Action, who = user) => jobs.staff.handle(who, { ...x, team })
    const { id: staff } = call({
      op: 'profile',
      stamp: state.staffStamp,
      name: '测试岗位',
      title: '复核员',
      department: '测试组',
      manager: user,
      duties: '核对交接事项',
      agents: [a.id],
    }) as { id: string }
    const trial = await confirmEmployeeTrial(call, staff, a.id, () => jobs.pump())
    const review = () => call({ op: 'detail', staff, id: trial }) as CaseDetail
    const original = review().confirmation
    assert.ok(original && review().outputs[0].answer)
    await restart()
    assert.deepEqual(review().confirmation, original)
    db.execute(user, {
      team,
      op: 'agent.save',
      id: a.id,
      rev: a.rev,
      config: { ...a.draft, prompt: '修订草稿不改变上线版本' },
    })
    call({ op: 'status', staff, rev: 1, status: 'active' })
    const dispatch = (title: string) =>
      (
        call({
          op: 'create',
          staff,
          lane: 'post',
          agent: a.id,
          nonce: uid(),
          title,
          text: '待交接',
          deadline: Date.now() + 180000,
          due: Date.now() + 60000,
        }) as { id: string }
      ).id
    const shown = dispatch('批准移交'),
      hidden = dispatch('保留给管理员')
    const preview = call({ op: 'handoverPreview', staff, manager: next }) as StaffHandover
    call({ op: 'handover', id: staff, rev: 2, manager: next, stamp: preview.stamp, cases: [shown] })
    await restart()
    const board = call({ op: 'board', staff }, next) as StaffBoard
    assert.deepEqual(
      board.cases.map((c) => c.id),
      [shown],
    )
    assert.equal(board.cases[0].status, 'human')
    assert.equal(board.cases[0].takenBy, next)
    assert.throws(() => call({ op: 'detail', staff, id: hidden }, next), denied)
    assert.equal((call({ op: 'board', staff }) as StaffBoard).roster[0].profile?.trial?.proof, original.proof)
    assert.equal(db.db.prepare("SELECT count(*) AS n FROM jobs WHERE status='scheduled'").get()?.n, 0)
  } finally {
    await jobs.close()
    if (db.db.isOpen) db.db.close()
    rmSync(dir, { recursive: true })
    t.diagnostic('已清理 ' + dir)
  }
})
