import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, existsSync, copyFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { unzipSync, strFromU8, zipSync, strToU8 } from 'fflate'
import { openSkillPackage, packageSkill } from '../src/skillPackage.ts'
import { workbook } from '../src/sheet.ts'
import { backupData, restoreData } from '../server/backup.ts'
import { Store } from '../server/store.ts'
import { Runtime } from '../server/runtime.ts'
import { Jobs } from '../server/jobs.ts'
import { acquireInstance } from '../server/instance.ts'

test('同一数据目录只允许一个任务执行器，释放后可重新启动', (t) => {
  const dir = mkdtempSync(resolve(tmpdir(), 'mira-instance-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const first = acquireInstance(dir)
  try {
    assert.throws(() => acquireInstance(dir), /已有 Mira 服务/)
  } finally {
    first.close()
  }
  const next = acquireInstance(dir)
  next.close()
})

test('XLSX 导出只写文字，保留非 ASCII、前置零与公式样式的普通文本', () => {
  const buffer = workbook([
    ['名称', '编号', '输入'],
    ['雨衣 & 箱子', '0012', '=A1+4'],
    ['明天', '<条码>', '+2'],
  ])
  const zip = unzipSync(buffer)
  assert.ok(zip['xl/styles.xml'])
  const sheet = strFromU8(zip['xl/worksheets/sheet1.xml'])
  assert.match(sheet, /雨衣 &amp; 箱子/)
  assert.match(sheet, /0012/)
  assert.match(sheet, /=A1\+4/)
  assert.match(sheet, /&lt;条码&gt;/)
  assert.doesNotMatch(sheet, /<f[ >]/)
  assert.throws(() => workbook([['1'.repeat(32768)]]))
})

test('在线快照完整可恢复，不能覆盖原目录，恢复后外部操作不自动执行', async (t) => {
  const dir = mkdtempSync(resolve(tmpdir(), 'mira-backup-'))
  const next = resolve(dir, 'restored')
  const db = new Store(resolve(dir, 'mira.sqlite'), () => [
    { id: 'local', name: 'test', context: 8192, provider: 'local', ready: true },
  ])
  let copy: Store | undefined
  t.after(() => {
    copy?.db.close()
    db.db.close()
    rmSync(dir, { force: true, recursive: true })
  })
  const session = db.onboard()
  const { team } = db.state(session.user)
  const key = 'internal-test-key'
  const model = String(
    db.execute(session.user, {
      op: 'connector.save',
      team: team.id,
      kind: 'chat',
      name: '对话',
      model: 'llm',
      key,
      url: 'https://test.example.test/v1',
    }),
  )
  const job = new Jobs(new Runtime(db)).start(session.user, {
    op: 'send',
    team: team.id,
    agent: team.agents[0].id,
    v: 1,
    text: '等待至明天',
    due: Date.now() + 86400000,
  })
  const backup = await backupData(resolve(dir, 'mira.sqlite'), resolve(dir, 'backup'))
  assert.ok(backup.requiresKey)
  assert.ok(!existsSync(resolve(backup.dir, 'connectors.key')))
  assert.equal(db.session(session.token), session.user)
  await assert.rejects(restoreData(backup.dir, dir), /EEXIST/)
  await restoreData(backup.dir, next)
  copy = new Store(resolve(next, 'mira.sqlite'))
  assert.equal(copy.session(session.token), undefined)
  const saved = new Jobs(new Runtime(copy)).read(session.user, team.id, job.id)
  assert.equal(saved.status, 'paused')
  assert.equal(saved.text, '等待至明天')
  if (!process.env.MIRA_MASTER_KEY) {
    assert.throws(() => copy!.registry.get(team.id, model), /凭据不可用/)
    assert.throws(
      () =>
        copy!.execute(session.user, {
          op: 'connector.save',
          team: team.id,
          kind: 'chat',
          name: '另一个',
          model: 'llm',
          key,
          url: 'https://test.example.test/v1',
        }),
      /恢复原连接密钥/,
    )
    copyFileSync(resolve(dir, 'connectors.key'), resolve(next, 'connectors.key'))
  }
  assert.equal(copy.registry.get(team.id, model)?.key, key)
  assert.equal(db.session(session.token), session.user)
  appendFileSync(resolve(backup.dir, 'mira.sqlite'), 'modified')
  await assert.rejects(restoreData(backup.dir, resolve(dir, 'broken')), /不匹配/)
})

test('技能包导出后可再导入，保留文字附录，拒绝歧义清单并忽略程序文件', (t) => {
  const store = new Store(':memory:')
  t.after(() => store.db.close())
  const skill = store.state(store.onboard().user).team.skills[0]
  const files = [
    { name: 'references/凭证.md', text: '门店凭证' },
    { name: 'assets/示例.csv', text: '编号,姓名\n001,小张' },
  ]
  const version = { ...skill.versions[0], files }
  const bytes = packageSkill(skill, version)
  const parsed = openSkillPackage(bytes)
  assert.equal(parsed.skill.slug, skill.slug)
  assert.equal(parsed.skill.content, version.content)
  assert.deepEqual(parsed.files, files)
  const markdown = unzipSync(bytes)['SKILL.md']
  const nested = openSkillPackage(
    zipSync({
      'demo/SKILL.md': markdown,
      'demo/assets/hello.md': strToU8('附录'),
      'demo/scripts/no.js': strToU8('ignore'),
      'demo/../outside.txt': strToU8('ignore'),
    }),
  )
  assert.deepEqual(nested.files, [{ name: 'assets/hello.md', text: '附录' }])
  assert.throws(
    () => openSkillPackage(zipSync({ 'one/SKILL.md': markdown, 'two/SKILL.md': markdown })),
    /一份 SKILL/,
  )
  assert.throws(
    () => openSkillPackage(zipSync({ 'SKILL.md': markdown, 'assets/large.md': strToU8('a'.repeat(70000)) })),
    /过长/,
  )
})
