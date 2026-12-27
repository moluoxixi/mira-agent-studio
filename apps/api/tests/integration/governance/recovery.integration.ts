import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { backupData, restoreData, verifiedSnapshot } from '../../../src/infrastructure/storage/backup.ts'
import { archiveProjection, restoreProjection } from '../../../src/infrastructure/storage/central-backup.ts'
import { tables, recoveryTables } from '../../../src/infrastructure/storage/tables.ts'
import { Envelope } from '../../../src/infrastructure/objects/objects.ts'
import { recoveryTick } from '../../../src/modules/recovery/recovery.ts'
import { recoveryApi } from '../../../src/modules/recovery-drills/public.ts'
import {
  appendErasure,
  assertRestoredCurrent,
  saveSetting,
  setting,
  withRecoveryLedger,
  trackGrantChanges,
  latestErasure,
  currentChecks,
  verifyDrill,
} from '../../../src/modules/recovery-guard/public.ts'
import { initNotify, notifyApi, tickNotify } from '../../../src/modules/inbox/notify.ts'
import { claimJob } from '../../../src/modules/jobs/job-ownership.ts'
import { eventPage } from '../../../src/modules/job-events/public.ts'
import { deliveryState, tickTerminal } from '../../../src/modules/jobs/terminal-notices.ts'
import { candidates, expireCopies } from '../../../src/modules/recovery/recovery-copies.ts'
import { defaultPlan, type RecoveryBoard } from '@mira/domain/recovery'
import { AppError, digest, uid } from '../../../src/domain/core.ts'
import type { WorkItem } from '@mira/domain/web'

const day = 86400000
const denied = (e: unknown) => e instanceof AppError && e.status === 403
const gen = () => randomBytes(20).toString('hex')
const providers = () => [
  { id: 'local', provider: 'local' as const, name: '隔离', context: 8192, ready: true },
]
function lab(t: TestContext, central = false) {
  const folder = mkdtempSync(resolve(tmpdir(), 'recovery-test-'))
  t.diagnostic('演练专属目录 ' + folder)
  const root = resolve(folder, 'managed'),
    old = process.env
  const file = central ? ':memory:' : resolve(folder, 'mira.sqlite')
  process.env = { TMPDIR: folder, MIRA_BACKUP_DIR: root }
  const stores: Store[] = []
  t.after(() => {
    for (const item of stores) if (item.db.isOpen) item.db.close()
    process.env = old
    rmSync(folder, { recursive: true })
    assert.equal(existsSync(folder), false)
  })
  function open(name = file) {
    const next = new Store(name, providers)
    stores.push(next)
    return next
  }
  if (central) process.env.MIRA_MASTER_KEY = randomBytes(32).toString('base64')
  const store = open(),
    actor = store.onboard(),
    user = actor.user,
    team = store.profile(user).teams[0].id
  const call = (op: string, extra: Record<string, unknown> = {}, who = actor) =>
    recoveryApi(
      store,
      who.user,
      { team, op, confirm: true, ...extra },
      digest(who.token),
    ) as Promise<RecoveryBoard>
  const path = () => resolve(root, candidates(store, Date.now())[0].copy.name)
  const bind = async (person = user, login = 'lab.admin') => {
    const password = gen()
    await store.editAccount(person, { op: 'profile', name: '虚构人员', login, password })
    return { op: 'login', login, password }
  }
  return { folder, root, file, open, store, actor, user, team, call, path, bind }
}
function seed(f: ReturnType<typeof lab>) {
  const { store, user, team } = f
  const secret = gen(),
    memory = gen(),
    receipt = gen()
  const agent = store.space(user, team).team.agents[0]
  const id = String(store.execute(user, { op: 'kb.create', team, name: '演练知识库' }))
  store.execute(user, { op: 'kb.save', team, id, name: '虚构手册', content: '核实演练资料 ' + secret })
  const jobs = new Jobs(new Runtime(store))
  const job = jobs.start(user, {
    op: 'send',
    team,
    agent: agent.id,
    v: 1,
    text: '待核实',
    files: [{ name: '虚构.txt', text: secret }],
    due: Date.now() + day,
  })
  const db = store.db
  const item = jobs.read(user, team, job.id)
  Object.assign(item, {
    approvedBy: user,
    approvalSeal: { by: user, proof: uid(), at: Date.now() },
    assignedReviewer: user,
    progress: {
      steps: [
        { id: 'done', kind: 'operation', status: 'done', result: [{ name: '已完成', text: secret }] },
        { id: 'approved', kind: 'operation', status: 'ready', proof: '旧审批', approvedBy: user },
        { id: 'active', kind: 'operation', status: 'running', outcome: 'sending' },
      ],
    },
  })
  db.prepare('UPDATE jobs SET body=? WHERE id=?').run(JSON.stringify(item), job.id)
  db.prepare('INSERT INTO staffMemories VALUES(?,?,?,?,?)').run(
    uid(),
    team,
    'fixture',
    'personal',
    JSON.stringify({ text: memory }),
  )
  db.prepare('INSERT INTO billingEntries VALUES(?,?,?,?,?)').run(
    team,
    'invoice',
    uid(),
    Date.now(),
    JSON.stringify({ amount: 9, code: receipt }),
  )
  db.prepare('INSERT INTO quality VALUES(?,?,?,?,?,?,?)').run(
    team,
    'policy',
    uid(),
    agent.id,
    Date.now(),
    Date.now() + day,
    JSON.stringify({ nextTest: Date.now() + day }),
  )
  db.prepare('INSERT INTO operations VALUES(?,?,?,?,?,?)').run(
    'op',
    team,
    job.id,
    Date.now(),
    gen(),
    JSON.stringify({ state: 'done', receipt }),
  )
  db.prepare('INSERT INTO operations VALUES(?,?,?,?,?,?)').run(
    'unknown',
    team,
    job.id,
    Date.now(),
    gen(),
    JSON.stringify({ state: 'sending' }),
  )
  const space = store.space(user, team).team
  space.agents[0].draft.prompt = '未发布草稿' + secret
  space.agents[0].rev = 9
  store.write(space)
  store.execute(user, { op: 'invite', team, role: 'editor' })
  return { job, secret, memory, receipt, id }
}

test('管理员权限、参数边界、自动备份互斥与重开后持久化，受管到期清理只删除本实例已核对的文件', async (t) => {
  const f = lab(t),
    { store, user, team, call, root } = f
  const outsider = store.onboard()
  await assert.rejects(call('board', {}, outsider), denied)
  await assert.rejects(call('backup', {}, outsider), denied)
  await assert.rejects(
    call('save', { revision: 0, plan: { ...defaultPlan('sqlite'), enabled: true, keepDays: 0 } }),
    /保留/,
  )
  await assert.rejects(call('backup', { confirm: false }), /确认/)
  await recoveryTick(store)
  assert.equal(existsSync(root), false)
  const plan = { ...defaultPlan('sqlite'), enabled: true, intervalMinutes: 15, lossMinutes: 30, keepDays: 1 }
  const view = await call('save', { revision: 0, plan: { ...plan, secret: 'not-saved' } })
  assert.deepEqual(view.plan, plan)
  await assert.rejects(call('save', { revision: 0, plan }), /变更/)
  await Promise.all(Array.from({ length: 8 }, () => recoveryTick(store)))
  const updated = await call('board')
  assert.equal(updated.copies, 1)
  assert.equal(updated.latest.backup?.trigger, 'auto')
  assert.equal(updated.nextAt, updated.lastAt! + 15 * 60000)
  const saved = f.path()
  assert.deepEqual(readdirSync(saved).sort(), ['manifest.json', 'mira.sqlite'])
  assert.equal(JSON.stringify(updated).includes(f.folder), false)
  store.db.close()
  const reopened = f.open()
  const read = (await recoveryApi(reopened, user, { op: 'board', team })) as RecoveryBoard
  assert.deepEqual(read.plan, plan)
  await recoveryTick(reopened)
  assert.equal(candidates(reopened, Date.now()).length, 1)
  const untouched = resolve(root, 'mira-unknown')
  mkdirSync(untouched)
  writeFileSync(resolve(untouched, 'mira.sqlite'), 'unmanaged')
  const hold = resolve(saved, 'not-ours')
  writeFileSync(hold, 'unmanaged')
  const now = Date.now() + day + 1000
  assert.equal((await expireCopies(reopened, now)).ok, false)
  assert.equal(readFileSync(hold, 'utf8'), 'unmanaged')
  rmSync(hold)
  assert.equal((await expireCopies(reopened, now)).ok, true)
  assert.equal(existsSync(saved), false)
  assert.equal(readFileSync(resolve(untouched, 'mira.sqlite'), 'utf8'), 'unmanaged')
  assert.equal(candidates(reopened, now, true).length, 0)
})

test('实际任务调度器启动时补做一次，关闭时等待落盘，停用计划后仍清理到期快照', async (t) => {
  const f = lab(t)
  const plan = { ...defaultPlan('sqlite'), enabled: true, intervalMinutes: 30, keepDays: 1 }
  await f.call('save', { revision: 0, plan })
  async function tick() {
    const worker = new Jobs(
      new Runtime(f.store, async () => {
        throw Error('禁止业务调用')
      }),
    )
    try {
      worker.startWorker()
    } finally {
      await worker.close()
    }
  }
  await tick()
  await tick()
  const state = await f.call('board')
  assert.equal(state.copies, 1)
  assert.equal(state.latest.backup?.trigger, 'auto')
  const path = f.path()
  await f.call('save', { revision: state.revision, plan: { ...plan, enabled: false } })
  const now = Date.now
  try {
    const afterExpiry = state.oldestExpiry! + 1
    Date.now = () => afterExpiry
    await tick()
    assert.equal(existsSync(path), false)
    const next = await f.call('board')
    assert.equal(next.copies, 0)
    assert.equal(next.latest.cleanup?.ok, true)
    assert.equal(next.latest.cleanup?.trigger, 'auto')
    assert.equal(next.events.filter((event) => event.kind === 'backup').length, 1)
  } finally {
    Date.now = now
  }
})

test('命令行备份登记到与页面相同的目录，不重新启动业务库或清理源会话', async (t) => {
  const f = lab(t)
  const file = resolve(f.folder, 'mira.sqlite')
  assert.equal(f.file, file)
  const token = gen()
  f.store.db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(token, f.user, 1)
  const report = execFileSync(process.execPath, ['scripts/data.ts', 'backup'], {
    encoding: 'utf8',
    env: { ...process.env, MIRA_DATA_DIR: f.folder },
  })
  assert.match(report, /已登记/)
  assert.equal(f.store.db.prepare('SELECT expires FROM sessions WHERE digest=?').get(token)?.expires, 1)
  assert.equal((await f.call('board')).copies, 1)
  const image = new DatabaseSync(await verifiedSnapshot(f.path()), { readOnly: true })
  try {
    assert.equal(image.prepare('SELECT 1 FROM sessions').get(), undefined)
  } finally {
    image.close()
  }
  assert.equal((await f.call('drill')).latest.drill?.ok, true)
  const elsewhere = resolve(f.folder, 'changed')
  await assert.rejects(backupData(file, elsewhere), /删除记录目录已变更/)
  assert.equal(existsSync(elsewhere), false)
  process.env.MIRA_RECOVERY_LEDGER_DIR = f.root
  const second = await backupData(file, elsewhere)
  await restoreData(second.dir, resolve(f.folder, 'restored'))
})

test('调度目录失效、执行中断与恢复，失败告警不包含路径、凭据或业务内容', async (t) => {
  const f = lab(t)
  const plan = { ...defaultPlan('sqlite'), enabled: true }
  const marker = gen()
  writeFileSync(f.root, marker)
  await f.call('save', { revision: 0, plan })
  await recoveryTick(f.store)
  const failure = await f.call('board')
  assert.equal(failure.latest.backup?.ok, false)
  assert.match(failure.alerts.join(''), /备份失败/)
  assert.ok(!JSON.stringify(failure).includes(marker) && !JSON.stringify(failure).includes(f.folder))
  assert.equal(failure.copies, 0)
  await recoveryTick(f.store)
  assert.equal((await f.call('board')).events.length, failure.events.length)
  rmSync(f.root)
  f.store.db.exec(
    "CREATE TEMP TRIGGER cannot_register BEFORE INSERT ON recoveryCopies BEGIN SELECT raise(ABORT,'fixture'); END",
  )
  assert.equal((await f.call('backup')).latest.backup?.ok, false)
  assert.ok(readdirSync(f.root).every((name) => name.endsWith('.head')))
  f.store.db.exec('DROP TRIGGER cannot_register')
  saveSetting(f.store.db, 'running', { at: Date.now(), kind: 'backup', trigger: 'auto' })
  await recoveryTick(f.store)
  assert.match((await f.call('board')).alerts.join(''), /中断/)
  assert.equal(setting(f.store.db, 'running'), undefined)
  saveSetting(f.store.db, 'schedule', { nextAt: 1 })
  await recoveryTick(f.store)
  const recovered = await f.call('board')
  assert.equal(recovered.latest.backup?.ok, true)
  assert.deepEqual(recovered.alerts, [])
  assert.ok(recovered.events.find((e) => e.kind === 'backup' && !e.ok))
})

test('跳过损坏快照后隔离恢复，核对真实业务行、旧审批、记忆、账单、已发回执与升级中断回退，不重放', async (t) => {
  const f = lab(t)
  await f.bind()
  const { job, secret, memory, receipt, id } = seed(f)
  await f.call('backup')
  const first = f.path()
  await f.call('backup')
  const second = f.path()
  assert.notEqual(first, second)
  appendFileSync(resolve(second, 'mira.sqlite'), 'damage')
  const view = await f.call('drill')
  const result = view.latest.drill!
  assert.equal(result.ok, true, result.message)
  assert.equal(result.skipped, 1)
  assert.ok(result.lossMs! >= 0 && result.recoveryMs! >= 0)
  for (const label of [
    '成员与登录',
    '授权与连接',
    '未发布草稿',
    '已发布版本',
    '账单',
    '记忆',
    '待办',
    '业务回执',
    '知识原文',
    '待办与授权冻结',
    '升级中断回退',
  ])
    assert.ok(
      result.checks?.some((x) => x.label === label && x.ok),
      label,
    )
  for (const hidden of [job.id, secret, memory, receipt, f.folder])
    assert.ok(!JSON.stringify(view).includes(hidden))
  assert.ok(readdirSync(f.folder).every((name) => !name.startsWith('mira-restore-drill-')))
  const target = resolve(f.folder, 'isolated')
  await restoreData(first, target)
  const restored = f.open(resolve(target, 'mira.sqlite'))
  assert.equal(restored.session(f.actor.token), undefined)
  assert.equal(restored.db.prepare('SELECT 1 FROM invites').get(), undefined)
  assert.equal(restored.db.prepare('SELECT 1 FROM quality WHERE due IS NOT NULL').get(), undefined)
  assert.equal(restored.db.prepare('SELECT 1 FROM recoveryCopies').get(), undefined)
  const data = restored.space(f.user, f.team).team
  assert.equal(data.agents[0].rev, 9)
  assert.notEqual(data.agents[0].draft.prompt, data.agents[0].releases[0].config.prompt)
  assert.ok(
    restored.knowledge.search(data, id, '核实演练资料', [f.user]).some((d) => d.text.includes(secret)),
  )
  let sends = 0
  const worker = new Jobs(
    new Runtime(restored, async () => {
      sends++
      return { text: '不应调用', tokens: 1 }
    }),
  )
  try {
    worker.pump()
    worker.pump()
    const item = worker.read(f.user, f.team, job.id)
    assert.equal(item.status, 'paused')
    assert.equal(item.approvalSeal, undefined)
    assert.equal(item.approvedBy, undefined)
    assert.deepEqual(
      item.progress?.steps.map((s) => s.status),
      ['done', 'expired', 'uncertain'],
    )
    assert.equal(item.files[0].text, secret)
    assert.throws(() => worker.update(f.user, { op: 'resume', team: f.team, id: job.id }), /核对/)
    assert.equal(sends, 0)
    assert.equal(
      restored.db.prepare("SELECT json_extract(body,'$.receipt') AS r FROM operations WHERE id='op'").get()
        ?.r,
      receipt,
    )
    assert.equal(
      restored.db.prepare("SELECT json_extract(body,'$.state') AS s FROM operations WHERE id='unknown'").get()
        ?.s,
      'unknown',
    )
    assert.equal(f.store.db.prepare('SELECT status FROM jobs WHERE id=?').get(job.id)?.status, 'scheduled')
    assert.equal(f.store.session(f.actor.token), f.user)
    assert.equal(
      f.store.db.prepare("SELECT json_extract(body,'$.state') AS s FROM operations WHERE id='unknown'").get()
        ?.s,
      'sending',
    )
  } finally {
    await worker.close()
  }
})

test('升级预检识别未绑定账号、原密钥不匹配、部署配置变化及超出容许丢失窗口', async (t) => {
  const f = lab(t)
  await f.call('backup')
  assert.equal((await f.call('preflight')).latest.preflight?.ok, false)
  await f.bind()
  assert.ok(
    (await f.call('preflight')).latest.preflight?.checks?.some(
      (c) => c.label === '恢复后管理员登录' && !c.ok,
    ),
  )
  f.store.execute(f.user, {
    op: 'connector.save',
    team: f.team,
    kind: 'chat',
    model: 'test',
    name: '虚构',
    key: gen(),
    url: 'https://fixture.example.test/v1',
  })
  await f.call('backup')
  let report = (await f.call('preflight')).latest.preflight!
  assert.ok(report.ok, report.message)
  const original = resolve(f.folder, 'connectors.key'),
    held = resolve(f.folder, 'held')
  renameSync(original, held)
  writeFileSync(original, randomBytes(32))
  report = (await f.call('preflight')).latest.preflight!
  assert.ok(report.checks?.some((c) => c.label === '原密钥可用性' && !c.ok))
  rmSync(original)
  renameSync(held, original)
  process.env.MIRA_REQUIRE_LOGIN = '1'
  report = (await f.call('preflight')).latest.preflight!
  assert.ok(report.checks?.some((c) => c.label === '部署配置' && !c.ok))
  delete process.env.MIRA_REQUIRE_LOGIN
  f.store.db.prepare('UPDATE recoveryCopies SET at=at-?').run(2 * day)
  report = (await f.call('drill')).latest.drill!
  assert.equal(report.ok, false)
  assert.ok(report.checks?.some((c) => c.label === '数据丢失窗口' && !c.ok))
})

test('删除会话、成员离开和独立记录丢失都阻止旧快照直接上线，包括已经生成的待切换副本', async (t) => {
  const f = lab(t),
    { store, user, team } = f
  const jobs = new Jobs(new Runtime(store))
  const who = store.onboard().user
  store.execute(who, { op: 'team.join', code: store.execute(user, { op: 'invite', team, role: 'member' }) })
  const secret = gen()
  const job = jobs.start(user, {
    op: 'send',
    team,
    agent: store.space(user, team).team.agents[0].id,
    v: 1,
    text: secret,
  })
  jobs.update(user, { op: 'cancel', team, id: job.id })
  await jobs.close()
  await f.call('backup')
  const before = f.path(),
    pending = resolve(f.folder, 'pending')
  await restoreData(before, pending)
  jobs.update(user, { op: 'delete', team, session: job.session })
  assert.equal(store.db.prepare('SELECT 1 FROM jobs WHERE id=?').get(job.id), undefined)
  const target = resolve(f.folder, 'must-not-exist')
  await assert.rejects(restoreData(before, target), /删除或撤权/)
  assert.equal(existsSync(target), false)
  const former = new DatabaseSync(resolve(pending, 'mira.sqlite'))
  try {
    assert.throws(() => assertRestoredCurrent(former), /删除或撤权/)
  } finally {
    former.close()
  }
  await f.call('backup')
  const beforeDeparture = f.path()
  store.execute(user, { op: 'member.remove', team, id: who })
  await assert.rejects(restoreData(beforeDeparture, target), /删除或撤权/)
  assert.equal((await f.call('drill')).latest.drill?.ok, false)
  const erased = JSON.stringify(store.db.prepare('SELECT * FROM recoveryErasures').all())
  for (const value of [team, who, job.id, job.session, secret]) assert.ok(!erased.includes(value))
  await f.call('backup')
  const current = f.path()
  assert.equal((await f.call('drill')).latest.drill?.ok, true)
  const head = resolve(
    f.root,
    readdirSync(f.root).find((name) => name.endsWith('.head'))!,
  )
  renameSync(head, resolve(f.folder, 'detached.head'))
  await assert.rejects(restoreData(current, target), /删除或撤权/)
})

test('普通编辑和回滚不误封备份，撤权和删除记忆后旧副本禁止切回', async (t) => {
  const f = lab(t)
  const { team, user, store } = f
  const secret = gen(),
    id = uid()
  store.db
    .prepare('INSERT INTO staffMemories VALUES(?,?,?,?,?)')
    .run(id, team, 'employee', 'personal', JSON.stringify({ text: secret }))
  await f.call('backup')
  const image = f.path()
  const edit = (revoke: boolean) =>
    store.atomic(() =>
      withRecoveryLedger(store.db, () => {
        const space = store.space(user, team).team
        space.agents[0].draft.prompt = '编辑而不发布'
        if (revoke) space.services[0].enabled = false
        trackGrantChanges(store.db, space)
        store.write(space)
      }),
    )
  edit(false)
  const epoch = latestErasure(store.db)
  assert.throws(
    () =>
      store.atomic(() =>
        withRecoveryLedger(store.db, () => {
          appendErasure(store.db, team, 'preview', [secret])
          store.db.prepare('DELETE FROM staffMemories WHERE id=?').run(id)
          throw new AppError('取消预览')
        }),
      ),
    /取消预览/,
  )
  assert.equal(latestErasure(store.db), epoch)
  assert.equal((await f.call('drill')).latest.drill?.ok, true)
  assert.ok(store.space(user, team).team.services[0].enabled)
  edit(true)
  await assert.rejects(restoreData(image, resolve(f.folder, 'before-grant')), /删除或撤权/)
  await f.call('backup')
  const newer = f.path()
  store.atomic(() =>
    withRecoveryLedger(store.db, () => store.db.prepare('DELETE FROM staffMemories WHERE id=?').run(id)),
  )
  await assert.rejects(restoreData(newer, resolve(f.folder, 'before-delete')), /删除或撤权/)
  assert.ok(!JSON.stringify(store.db.prepare('SELECT * FROM recoveryErasures').all()).includes(secret))
})

test('本机快照、本机导入和中心恢复清空团队和个人消息许可，保留回执且不自动重发', async (t) => {
  const f = lab(t)
  const { store, user, team } = f
  initNotify(store.db)
  const until = Date.now() + day
  const tenant = uid()
  for (const recipient of ['', user])
    store.db
      .prepare('INSERT INTO noticeRoutes VALUES(?,?,?,?,?,?)')
      .run(team, recipient, tenant, 'demo', until, uid())
  for (const status of ['done', 'failed', 'sending'])
    store.db
      .prepare('INSERT INTO noticeDeliveries VALUES(?,?,?,?,?,?,?,?,?)')
      .run(status, team, user, 'demo', uid(), Date.now(), status, 1, uid())
  const fetch = globalThis.fetch
  let sent = 0
  globalThis.fetch = async () => {
    sent++
    throw Error('禁止真实投递')
  }
  t.after(() => {
    globalThis.fetch = fetch
  })
  process.env.MIRA_MASTER_KEY = randomBytes(32).toString('base64')
  process.env.MIRA_NOTICE_URL = 'https://notices.example.test/notify'
  const verify = async (restored: Store) => {
    assert.equal(restored.db.prepare('SELECT 1 FROM noticeRoutes').get(), undefined)
    await tickNotify(restored)
    await tickNotify(restored)
    const rows = restored.db.prepare('SELECT id,status,attempts FROM noticeDeliveries ORDER BY id').all()
    assert.deepEqual(
      rows.map((r) => [r.id, r.status, r.attempts]),
      [
        ['done', 'done', 1],
        ['failed', 'failed', 1],
        ['sending', 'unknown', 1],
      ],
    )
    assert.equal(sent, 0)
  }
  await f.call('backup')
  const image = f.path(),
    folder = resolve(f.folder, 'restored')
  await restoreData(image, folder)
  await verify(f.open(resolve(folder, 'mira.sqlite')))
  assert.ok((await f.call('drill')).latest.drill?.checks?.some((c) => c.label === '消息接收授权' && c.ok))
  for (const local of [true, false]) {
    const projection = f.open(':memory:')
    initNotify(projection.db)
    await restoreProjection(projection, local ? image : (await archiveProjection(store, f.root)).file, local)
    await verify(projection)
  }
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM noticeRoutes').get()?.n, 2)
  assert.equal(
    store.db.prepare("SELECT status FROM noticeDeliveries WHERE id='sending'").get()?.status,
    'sending',
  )
})

test('ARCH-01/07/10 · 本机、导入及加密恢复保留任务进度，冻结旧执行权和待发提醒，演练能识别缺项', async (t) => {
  const f = lab(t)
  const { store, team, user } = f
  process.env.MIRA_MASTER_KEY = randomBytes(32).toString('base64')
  process.env.MIRA_NOTICE_URL = 'https://notices.example.test/notify'
  process.env.MIRA_NOTICE_KEY = gen()
  process.env.MIRA_NOTICE_TERMINAL = '1'
  process.env.MIRA_NOTICE_DIRECTORY = JSON.stringify([{ team, user, recipient: 'sample01' }])
  let sent = 0
  t.mock.method(globalThis, 'fetch', async () => {
    sent++
    throw Error('禁止真实投递')
  })
  for (const op of ['approve', 'optIn']) {
    const { stamp } = await notifyApi(store, user, { team, op: 'list' })
    await notifyApi(store, user, { team, op, stamp, confirm: true })
  }
  const jobs = new Jobs(new Runtime(store, async () => assert.fail('禁止真实执行')))
  const due = Date.now() + day
  const create = () =>
    jobs.start(user, {
      op: 'send',
      team,
      agent: store.space(user, team).team.agents[0].id,
      v: 1,
      text: '恢复演练',
      due,
    })
  const cancelled = create()
  jobs.update(user, { team, op: 'cancel', id: cancelled.id })
  const item = jobs.read(user, team, cancelled.id)
  const pending = jobs.read(user, team, create().id)
  const original = eventPage(store.db, pending, 0)
  assert.deepEqual(
    original.events.map((e) => e.type),
    ['created', 'scheduled'],
  )
  const claim = claimJob(store, pending, due + 1)
  assert.ok(claim)
  assert.equal(currentChecks(store, user).find((c) => c.label === '在途操作')?.ok, false)
  assert.equal(deliveryState(store, item)?.state, 'waiting')
  const image = await backupData(f.file, f.root)
  const archive = await archiveProjection(store, f.root)
  const target = resolve(f.folder, 'recovered')
  await restoreData(image.dir, target)
  const local = f.open(resolve(target, 'mira.sqlite')),
    imported = f.open(':memory:'),
    central = f.open(':memory:')
  await restoreProjection(imported, image.dir, true)
  await restoreProjection(central, archive.file)
  for (const restored of [local, imported, central]) {
    const db = restored.db
    assert.equal(restored.session(f.actor.token), undefined)
    const page = eventPage(db, pending, 0)
    assert.deepEqual(page.events.slice(0, -1), original.events)
    assert.deepEqual([page.head, page.events.at(-1)?.type], [3, 'paused'])
    assert.equal(db.prepare('SELECT until FROM jobLeases WHERE job=?').get(pending.id)?.until, 0)
    await tickTerminal(restored, () => assert.fail('不应查询已冻结的投递'))
    assert.equal(deliveryState(restored, item)?.state, 'blocked')
    const expected = restored === central ? archive.original : image.original
    const check = (label: string) => verifyDrill(db, expected).find((c) => c.label === label)?.ok
    assert.ok(verifyDrill(db, expected).every((c) => c.ok))
    db.prepare('UPDATE jobLeases SET until=? WHERE job=?').run(due, pending.id)
    assert.equal(check('任务进度与执行权'), false)
    db.exec('UPDATE jobLeases SET until=0')
    db.prepare('DELETE FROM jobEvents WHERE job=? AND seq=2').run(pending.id)
    assert.equal(check('任务进度与执行权'), false)
    db.exec("UPDATE terminalNotices SET state='waiting'")
    assert.equal(check('消息接收授权'), false)
    db.exec('DELETE FROM terminalNotices')
    assert.equal(check('业务回执'), false)
  }
  assert.equal(sent, 0)
  assert.ok(claim.matches())
  assert.deepEqual(eventPage(store.db, pending, 0), original)
  assert.equal(deliveryState(store, item)?.state, 'waiting')
  await jobs.close()
})

test('快照到期不允许直接恢复，修改清单也不能解除到期限制', async (t) => {
  const f = lab(t)
  const saved = await backupData(f.file, f.root, Date.now() - 1000)
  await assert.rejects(verifiedSnapshot(saved.dir), /到期/)
  const path = resolve(saved.dir, 'manifest.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ ...manifest, expires: 0 }))
  await assert.rejects(verifiedSnapshot(saved.dir), /到期/)
  writeFileSync(path, JSON.stringify({ ...manifest, expires: Date.now() + day }))
  await assert.rejects(verifiedSnapshot(saved.dir), /不匹配/)
})

test('两人交接要求指定接任者重新登录，拒绝旧会话、冒领和重放，交接后原授权和旧备份均失效', async (t) => {
  const f = lab(t),
    { store, team, user, actor } = f
  await f.bind()
  const next = store.onboard(),
    other = store.onboard()
  store.execute(next.user, {
    op: 'team.join',
    code: store.execute(user, { op: 'invite', team, role: 'member' }),
  })
  await assert.rejects(f.call('offer', { id: next.user }), denied)
  const login = await f.bind(next.user, 'successor')
  await f.call('backup')
  const before = f.path()
  process.env.MIRA_OPERATORS = user
  await assert.rejects(f.call('offer', { id: next.user }), /名单/)
  delete process.env.MIRA_OPERATORS
  await f.call('offer', { id: next.user })
  const action = (op: string, who: typeof actor, id?: string) =>
    recoveryApi(store, who.user, { op, team, id, confirm: true }, digest(who.token))
  const old = await action('notice', next)
  assert.ok('offer' in old && old.offer && !old.offer.fresh)
  const id = old.offer.id
  await assert.rejects(action('accept', next, id), denied)
  await assert.rejects(action('accept', other, id), denied)
  const fresh = await store.login(login)
  await action('accept', fresh, id)
  assert.equal(store.registry.operator(user), false)
  assert.equal(store.registry.operator(fresh.user), true)
  assert.equal(store.session(actor.token), undefined)
  assert.equal(store.session(next.token), undefined)
  assert.equal(store.session(fresh.token), fresh.user)
  await assert.rejects(f.call('board'), denied)
  await assert.rejects(action('accept', fresh, id), denied)
  await assert.rejects(restoreData(before, resolve(f.folder, 'blocked')), /删除或撤权/)
  store.db.close()
  const again = f.open()
  assert.equal(again.registry.operator(fresh.user), true)
  assert.equal(again.registry.operator(user), false)
})

test('中心归档与本机导入分开保存行号和扫描进度，兼容旧归档的同名字段', async (t) => {
  const f = lab(t, true)
  const [a, b] = f.store.profile(f.user).teams
  const c = f.store.profile(f.store.onboard().user).teams[0]
  const save = f.store.db.prepare('INSERT INTO incidentScans(rowid,team,position,body) VALUES(?,?,?,?)')
  save.run(4, a.id, 0, '{}')
  save.run(8, b.id, 51, '{}')
  save.run(12, c.id, 51, '{}')
  const read = (store: Store) =>
    store.db.prepare('SELECT rowid,team,position FROM incidentScans ORDER BY rowid').all()
  const snapshot = await archiveProjection(f.store, f.root)
  const current = f.open()
  await restoreProjection(current, snapshot.file)
  assert.deepEqual(read(current), read(f.store))

  // Reproduce the actual v2 SELECT. Node SQLite retains only the business
  // cursor when both columns are named "position", even when it is zero.
  const header = 'mira-archive/2/' + randomBytes(16).toString('hex') + '/' + (Date.now() + day)
  const key = new Envelope(Buffer.from(process.env.MIRA_MASTER_KEY!, 'base64'), header)
  const lines = [header]
  let count = 0
  for (const table of tables) {
    if (['sessions', 'invites', 'skillReceipts', 'fileAssets'].includes(table)) continue
    for (const row of f.store.db
      .prepare('SELECT rowid AS position,* FROM ' + table + ' ORDER BY rowid')
      .iterate())
      lines.push(key.seal(String(count++), JSON.stringify({ table, row })).toString('base64'))
  }
  lines.push('end/' + key.fingerprint('end/' + count))
  const file = resolve(f.root, 'legacy.mira')
  writeFileSync(file, lines.join('\n') + '\n')
  const legacy = f.open()
  await restoreProjection(legacy, file)
  assert.deepEqual(
    read(legacy).map(({ team, position }) => [team, position]),
    [
      [a.id, 0],
      [b.id, 51],
      [c.id, 51],
    ],
  )
  const sqlite = f.open(resolve(f.folder, 'source.sqlite'))
  const user = sqlite.onboard().user
  const team = sqlite.profile(user).teams[0].id
  sqlite.db.prepare("INSERT INTO incidentScans(rowid,team,position,body) VALUES(12,?,0,'{}')").run(team)
  const local = await backupData(resolve(f.folder, 'source.sqlite'), resolve(f.folder, 'local'))
  const imported = f.open()
  await restoreProjection(imported, local.dir, true)
  assert.deepEqual(read(imported), read(sqlite))
})

test('中心投影在线加密、错误密钥、截断、原子回滚、撤权屏障和本机导入使用同一恢复事务', async (t) => {
  const f = lab(t, true)
  assert.ok(recoveryTables.every((name) => tables.includes(name)))
  f.store.db.exec('PRAGMA temp_store=MEMORY')
  assert.ok(
    f.store.db.prepare("SELECT 1 FROM temp.sqlite_schema WHERE name='recovery_staffMemories_DELETE'").get(),
  )
  await f.bind()
  const sample = seed(f)
  let flushes = 0
  f.store.control = {
    flush: async () => {
      flushes++
    },
    info: () => ({ online: true, objects: true, cleanup: false }),
  } as unknown as NonNullable<Store['control']>
  await f.call('backup')
  assert.ok(flushes >= 2)
  const file = f.path()
  const bytes = readFileSync(file)
  for (const hidden of [sample.secret, sample.memory, sample.receipt, f.user, f.team])
    assert.ok(!bytes.includes(hidden))
  const target = f.open()
  const key = process.env.MIRA_MASTER_KEY!
  process.env.MIRA_MASTER_KEY = randomBytes(32).toString('base64')
  await assert.rejects(restoreProjection(target, file), /无法解密/)
  process.env.MIRA_MASTER_KEY = key
  const broken = resolve(f.root, 'broken.mira')
  writeFileSync(broken, bytes.subarray(0, bytes.length - 40))
  await assert.rejects(restoreProjection(target, broken), /不完整/)
  assert.equal(target.db.prepare('SELECT 1 FROM accounts').get(), undefined)
  const expired = await archiveProjection(f.store, f.root, Date.now() - 1)
  await assert.rejects(restoreProjection(target, expired.file), /已到期/)
  assert.equal(target.db.prepare('SELECT 1 FROM accounts').get(), undefined)
  await restoreProjection(target, file)
  assert.equal(target.session(f.actor.token), undefined)
  assert.ok(
    target.knowledge
      .search(target.space(f.user, f.team).team, sample.id, '核实演练资料', [f.user])
      .some((h) => h.text.includes(sample.secret)),
  )
  const job = JSON.parse(
    String(target.db.prepare('SELECT body FROM jobs WHERE id=?').get(sample.job.id)?.body),
  ) as WorkItem
  assert.equal(job.status, 'paused')
  assert.equal(job.files[0].text, sample.secret)
  await assert.rejects(restoreProjection(target, file), /已有数据/)
  assert.equal((await f.call('drill')).latest.drill?.ok, true)
  appendErasure(f.store.db, f.team, 'member', [gen()])
  await assert.rejects(restoreProjection(f.open(), file), /删除或撤权/)
  assert.throws(() => assertRestoredCurrent(target.db), /删除或撤权/)
  assert.equal((await f.call('drill')).latest.drill?.ok, false)
  const localFile = resolve(f.folder, 'local.sqlite'),
    local = f.open(localFile)
  const localUser = local.onboard()
  const snapshot = await backupData(localFile, resolve(f.folder, 'local-snapshots'))
  const imported = f.open()
  await restoreProjection(imported, snapshot.dir, true)
  assert.equal(imported.profile(localUser.user).teams.length, 2)
  const fresh = await archiveProjection(imported, f.root)
  await restoreProjection(f.open(), fresh.file)
  appendErasure(local.db, local.profile(localUser.user).teams[0].id, 'conversation', [gen()])
  await assert.rejects(restoreProjection(f.open(), snapshot.dir, true), /删除或撤权/)
  await assert.rejects(restoreProjection(f.open(), fresh.file), /删除或撤权/)
})

test('受控并发实际经过任务执行与队列，逐项评价未达标指标，四类故障恢复不访问真实服务', async (t) => {
  const f = lab(t)
  const original = globalThis.fetch
  let external = 0
  globalThis.fetch = async () => {
    external++
    throw Error('隔离演练禁止网络')
  }
  t.after(() => {
    globalThis.fetch = original
  })
  const plan = { ...defaultPlan('sqlite'), concurrency: 6, requests: 24, queueMs: 1, throughput: 10000 }
  await f.call('save', { revision: 0, plan })
  const result = (await f.call('capacity')).latest.capacity!
  assert.equal(result.ok, false)
  assert.equal(result.capacity?.peak, 6)
  assert.equal(result.capacity.completed, 24)
  assert.equal(result.capacity.failed, 0)
  assert.ok(result.capacity.queueMs > 1)
  assert.ok(result.capacity.responseMs >= result.capacity.queueMs)
  assert.ok(result.checks?.some((c) => !c.ok && c.label === '成功吞吐'))
  assert.ok(result.checks?.some((c) => !c.ok && c.label === '排队 P95'))
  const faults = (await f.call('faults')).latest.faults!
  assert.ok(faults.ok, JSON.stringify(faults.checks))
  assert.equal(faults.checks!.length, 4)
  assert.equal(external, 0)
  for (const table of ['jobs', 'runs', 'billingCalls', 'operations'])
    assert.equal(f.store.db.prepare('SELECT 1 FROM ' + table).get(), undefined)
  t.diagnostic(JSON.stringify(result.capacity))
})
