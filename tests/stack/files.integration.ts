import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { request } from 'node:http'
import { Client } from 'pg'
import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3'
import { Lab, listen, until, secret } from './engine.ts'
import { central } from './storage.ts'
import { application } from '../../apps/api/src/bootstrap/http.ts'
import { openStorage, closeStorage, openQueue } from '../../apps/api/src/infrastructure/storage/storage.ts'
import { digest } from '../../apps/api/src/domain/core.ts'
import { Envelope, Objects } from '../../apps/api/src/infrastructure/objects/objects.ts'
import {
  archiveProjection,
  restoreCentral,
} from '../../apps/api/src/infrastructure/storage/central-backup.ts'
import { expireFiles } from '../../apps/api/src/modules/files/file-assets.ts'
import { emptyConfig } from '@mira/domain/types'
import type { WorkItem } from '@mira/domain/web'

test(
  'NestJS + Fastify → PostgreSQL 与 MinIO 分层、原件断连与重试、导出鉴权、恢复和按来源共享限流',
  { timeout: 160000 },
  async (t) => {
    const lab = new Lab(t)
    const { pg, bucket, client, env } = await central(lab)
    const sql = new Client({
      host: '127.0.0.1',
      port: pg.port(5432),
      database: 'mira',
      user: 'mira',
      password: pg.password,
    })
    await sql.connect()
    lab.after(() => sql.end())
    const keys = async () =>
      (
        await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: 'mira/v1/' + lab.label + '/' }))
      ).Contents?.map((v) => v.Key!) || []
    const rows = async () =>
      (
        await sql.query(
          'SELECT relation,ordinal,payload,object_key FROM mira_records WHERE installation=$1',
          [lab.label],
        )
      ).rows
    const tickets = async () =>
      (await sql.query('SELECT * FROM mira_object_gc WHERE installation=$1', [lab.label])).rows.length
    const cipher = new Envelope(Buffer.from(env.MIRA_MASTER_KEY, 'base64'), lab.label)
    const open = async () => {
      const store = await openStorage(lab.root)
      const server = await application(store, {
        generate: async (g) => {
          g.emit('普通回答')
          return { text: '普通回答', tokens: 1 }
        },
      })
      const url = await listen(server)
      let closed = false
      async function stop() {
        if (closed) return
        closed = true
        await server.dispose()
        await closeStorage(store)
      }
      lab.after(stop)
      return { store, url, stop }
    }
    let web = await open()
    const admin = web.store.onboard()
    const team = web.store.profile(admin.user).teams[1].id
    const other = web.store.onboard()
    const headers = (session = admin) => ({
      Origin: web.url,
      Cookie: 'mira_session=' + session.token,
      'X-Mira-User': session.user,
    })
    const send = (path: string, input: object, session = admin) =>
      fetch(web.url + '/api/' + path, {
        method: 'POST',
        headers: { ...headers(session), 'Content-Type': 'application/json' },
        body: JSON.stringify({ team, ...input }),
      })
    async function call(path: string, input: object, status = 200, session = admin): Promise<any> {
      const res = await send(path, input, session)
      const data = await res.json()
      if (status === 200 && res.status === 409 && data.impactPreview && !Object.hasOwn(input, 'impactLock'))
        return call(path, { ...input, impactLock: data.impactPreview.lock }, status, session)
      assert.equal(res.status, status, path + ' ' + (data.message || ''))
      return data
    }
    const act = async (input: object) => (await call('action', input)).result
    const state = await call('state', {})
    assert.equal(state.originals, true)
    const agent = {
      id: await act({
        op: 'agent.save',
        config: { ...emptyConfig('local'), name: '文件验收', prompt: '文件核对' },
      }),
      live: 1,
    }
    await act({ op: 'agent.publish', id: agent.id, rev: 1, note: '', audience: 'team' })
    const kb = await act({ op: 'kb.create', name: '原件联验' })
    const name = '季度交接.xlsx',
      visible = '可检索的说明',
      hidden = '隐藏的内容-' + secret()
    const bytes = Buffer.concat([Buffer.from(hidden), randomBytes(1024 * 1024 * 9)])
    const rawHeaders = (kind: string) => ({
      ...headers(),
      'Content-Type': 'application/octet-stream',
      'X-Mira-Team': team,
      'X-Mira-Kind': kind,
      'X-Mira-Name': encodeURIComponent(name),
      'X-Mira-Text-Sha256': digest(visible),
    })
    async function upload(kind: string, body = bytes) {
      const response = await fetch(web.url + '/api/files/upload', {
        method: 'POST',
        headers: rawHeaders(kind),
        body,
      })
      const result = await response.json()
      assert.equal(response.status, 200, result.message)
      assert.deepEqual(Object.keys(result), ['upload'])
      return result.upload as string
    }
    const original = async (input: object) => {
      const r = await send('files/original', input)
      assert.equal(r.status, 200)
      assert.match(r.headers.get('content-disposition')!, /^attachment;/)
      assert.equal(r.headers.get('cache-control'), 'no-store')
      assert.deepEqual(Buffer.from(await r.arrayBuffer()), bytes)
    }
    // A partial PUT has a durable ticket but never a business reference.
    const partial = request(web.url + '/api/files/upload', {
      method: 'POST',
      headers: { ...rawHeaders('attachment'), 'Content-Length': bytes.length },
    })
    partial.on('error', () => {})
    partial.write(bytes.subarray(0, 65536))
    await until('原件清理票', async () => (await tickets()) === 1, 5000, 50)
    assert.equal((await call('state', {})).me.id, admin.user)
    partial.destroy()
    await until('中断后清理', async () => (await tickets()) === 0, 8000, 50)
    assert.deepEqual(await keys(), [])
    const small = Buffer.from('临时内容')
    const temporary = await Promise.all(Array.from({ length: 4 }, () => upload('attachment', small)))
    const extra = await fetch(web.url + '/api/files/upload', {
      method: 'POST',
      headers: rawHeaders('attachment'),
      body: small,
    })
    assert.equal(extra.status, 429)
    await call('files/discard', { uploads: temporary }, 200, other)
    assert.equal((await keys()).length, 4)
    await call('files/discard', { uploads: temporary })
    assert.deepEqual(await keys(), [])
    const oversized = await fetch(web.url + '/api/files/upload', {
      method: 'POST',
      headers: rawHeaders('attachment'),
      body: Buffer.alloc(10 * 1024 * 1024 + 1),
    })
    assert.equal(oversized.status, 413)
    assert.equal(await tickets(), 0)
    const docUpload = await upload('document')
    const doc = await act({ op: 'kb.save', id: kb, name: '可检索资料', content: visible, upload: docUpload })
    const document = { kind: 'document', id: kb, doc, v: 1 }
    const read = await call('knowledge', { ...document, op: 'read' })
    assert.equal(read.original, true)
    assert.equal(read.content, visible)
    await original(document)
    const token = await upload('attachment')
    const input = {
      op: 'send',
      agent: agent.id,
      v: agent.live,
      text: '核对可见内容',
      files: [{ name, text: visible, upload: token }],
      nonce: secret(),
      due: Date.now() + 3600000,
    }
    await call('jobs', { ...input, files: [{ name, text: '换掉正文', upload: token }] }, 403)
    const independent = web.store.issue(admin.user)
    await call('jobs', input, 403, independent)
    const job = await call('jobs', input)
    assert.deepEqual(await call('jobs', input), job)
    const again = await upload('attachment')
    const changed = await upload('attachment', small)
    const retry = (upload: string) => ({ ...input, files: [{ name, text: visible, upload }] })
    assert.deepEqual(await call('jobs', retry(again)), job)
    await call('jobs', retry(changed), 409)
    await call('files/discard', { uploads: [again, changed] })
    const attachment = { kind: 'attachment', id: job.id, index: 0 }
    await original(attachment)
    await call('files/original', attachment, 403, other)
    const control = web.store.control!
    const downloadAsset = control.download.bind(control)
    const revoked = t.mock.method(control, 'download', async (...args: Parameters<typeof downloadAsset>) => {
      const data = await downloadAsset(...args)
      web.store.logout(independent.token)
      return data
    })
    await call('files/original', attachment, 403, independent)
    revoked.mock.restore()
    await original(attachment)
    const items = (await call('jobs', { op: 'list', session: job.session })).items
    assert.equal(items[0].files[0].original, true)
    assert.ok(!JSON.stringify(items).includes(token) && !JSON.stringify(items).includes(hidden))
    // Populate a finished file step deterministically without a model or credentials.
    await call('jobs', { op: 'cancel', id: job.id })
    const saved = JSON.parse(
      String(web.store.db.prepare('SELECT body FROM jobs WHERE id=?').get(job.id)!.body),
    ) as WorkItem
    const draft = '不可变文稿-' + secret(),
      evidence = '长证据'.repeat(2048)
    saved.answer = '留在数据库的普通回答'
    saved.status = 'done'
    saved.evidence = [
      { name: '片段', text: '短引用' },
      { name: '材料', text: evidence },
    ]
    saved.progress = {
      steps: [
        {
          kind: 'file',
          args: { name: '交付.md', text: draft },
          result: [{ name: '交付.md', text: draft }],
          status: 'done',
        } as unknown as NonNullable<WorkItem['progress']>['steps'][number],
      ],
    }
    web.store.db.prepare("UPDATE jobs SET status='done',body=? WHERE id=?").run(JSON.stringify(saved), job.id)
    await web.store.control!.flush()
    const row = (await rows()).find((item) => item.relation === 'jobs')
    const durable = JSON.parse(cipher.open('jobs/' + row.ordinal, row.payload))
    const jobData = JSON.parse(durable.record.body)
    assert.equal(jobData.answer, saved.answer)
    assert.equal(jobData.evidence[0].text, '短引用')
    assert.equal(jobData.files[0].name, name)
    assert.ok(
      !durable.record.body.includes(visible) &&
        !durable.record.body.includes(evidence) &&
        !durable.record.body.includes(draft),
    )
    const obj = await client.send(new GetObjectCommand({ Bucket: bucket, Key: row.object_key }))
    const bundle = cipher.open(row.object_key, Buffer.from(await obj.Body!.transformToByteArray()))
    assert.ok(
      bundle.includes(visible) &&
        bundle.includes(evidence) &&
        bundle.includes(draft) &&
        !bundle.includes(saved.answer),
    )
    const download = { id: job.id, kind: 'answer', format: 'md' }
    const exportResult = await send('files/export', download)
    assert.equal(exportResult.status, 200)
    assert.equal(await exportResult.text(), saved.answer)
    assert.equal((await keys()).length, 5)
    assert.equal(await (await send('files/export', download)).text(), saved.answer)
    assert.equal((await keys()).length, 5)
    const changePolicy = async (readOnly: boolean) => {
      const policy = await call('exportPolicy', { op: 'list' })
      await call('exportPolicy', { op: 'readOnly', rev: policy.revision, readOnly, reason: '原件访问联验' })
    }
    await changePolicy(true)
    await call('files/original', attachment, 403)
    await call('files/original', document, 403)
    await call('files/export', download, 403)
    await changePolicy(false)
    const expiredBackup = await archiveProjection(web.store, lab.root, Date.now() - 1)
    const backup = await archiveProjection(web.store, lab.root)
    process.env.MIRA_STORAGE_ID = lab.label + '-copy'
    await restoreCentral(backup.file)
    await web.stop()
    const priorToken = admin.token
    web = await open()
    assert.equal(web.store.session(admin.token), undefined)
    assert.equal(web.store.db.prepare('SELECT COUNT(*) AS n FROM fileAssets').get()?.n, 2)
    const next = web.store.issue(admin.user)
    admin.token = next.token
    await original(attachment)
    await original(document)
    await web.stop()
    process.env.MIRA_STORAGE_ID = lab.label
    admin.token = priorToken
    web = await open()
    assert.equal(web.store.session(admin.token), admin.user)
    await original(attachment)
    await original(document)
    const restored = (await call('jobs', { op: 'list', session: job.session })).items[0]
    assert.equal(restored.answer, saved.answer)
    assert.equal(restored.files[0].text, visible)
    assert.equal((await call('jobs', { op: 'artifact', id: job.id, index: 0 })).text, draft)
    await upload('attachment', Buffer.from('即将失效'))
    expireFiles(web.store.db, Date.now() + 3700000)
    await web.store.control!.flush()
    assert.equal((await keys()).length, 4)
    await call('jobs', { op: 'delete', session: job.session })
    await call('files/original', attachment, 404)
    await act({ op: 'kb.remove', id: kb, doc, v: 1 })
    assert.deepEqual(await keys(), [])
    assert.equal(await tickets(), 0)
    await web.stop()
    process.env.MIRA_STORAGE_ID = lab.label + '-stale'
    const staleUploads = t.mock.method(Objects.prototype, 'upload')
    await assert.rejects(restoreCentral(expiredBackup.file), /已到期/)
    await assert.rejects(restoreCentral(backup.file), /删除或撤权/)
    assert.equal(staleUploads.mock.callCount(), 0)
    staleUploads.mock.restore()
    const stale = await client.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: 'mira/v1/' + lab.label + '-stale/' }),
    )
    assert.equal(stale.KeyCount, 0)
    process.env.MIRA_STORAGE_ID = lab.label + '-copy'
    await assert.rejects(openStorage(lab.root), /删除或撤权/)
    process.env.MIRA_STORAGE_ID = lab.label
    web = await open()
    const { id: staff } = await call('staff', {
      op: 'profile',
      stamp: (await call('state', {})).staffStamp,
      name: '交接员',
      title: '值班',
      department: '运营',
      duties: '核对工作文件',
      manager: admin.user,
      agents: [agent.id],
    })
    const trial = {
      op: 'create',
      lane: 'post',
      staff,
      title: '带原件试岗',
      agent: agent.id,
      text: '核对文字',
      nonce: secret(),
      deadline: Date.now() + 600000,
      files: [{ name, text: visible, upload: await upload('attachment') }],
    }
    const caseFile = await call('staff', trial)
    assert.deepEqual(await call('staff', trial), caseFile)
    const replacement = await upload('attachment', small)
    await call('staff', { ...trial, files: [{ name, text: visible, upload: replacement }] }, 409)
    await call('files/discard', { uploads: [replacement] })
    const readCase = () => call('staff', { op: 'detail', staff, id: caseFile.id })
    const output = (await readCase()).outputs[0]
    assert.deepEqual(output.originalSlots, [0])
    assert.equal(output.attachmentDenied, undefined)
    const submitted = { kind: 'attachment', id: output.id, index: 0 }
    await original(submitted)
    await changePolicy(true)
    assert.match((await readCase()).outputs[0].attachmentDenied, /只读/)
    await call('files/original', submitted, 403)
    await web.stop()
    const a = (await openQueue())!,
      b = (await openQueue())!
    lab.after(() => a.close())
    lab.after(() => b.close())
    for (let i = 0; i < 12; i++) assert.ok(await (i % 2 ? a : b).reserveSignIn('login:sample', String(i)))
    assert.equal(await a.reserveSignIn('login:sample', 'denied'), undefined)
    assert.ok(await b.reserveSignIn('register:sample', 'new'))
    assert.ok(await a.reserveSignIn('login:other', 'new'))
  },
)

test('中心存储 v1 分离回答与附件，事务出错维持旧版，重试清理未提交的对象', { timeout: 90000 }, async (t) => {
  const lab = new Lab(t)
  const { pg, bucket, client, env } = await central(lab)
  const sql = new Client({
    host: '127.0.0.1',
    port: pg.port(5432),
    database: 'mira',
    user: 'mira',
    password: pg.password,
  })
  await sql.connect()
  lab.after(() => sql.end())
  const store = await openStorage(lab.root)
  const account = store.onboard()
  const team = store.profile(account.user).teams[0].id
  await closeStorage(store)
  const key = new Envelope(Buffer.from(env.MIRA_MASTER_KEY, 'base64'), lab.label)
  const objects = new Objects(lab.label, key)
  lab.after(() => objects.close())
  const keys = async () =>
    (await client.send(new ListObjectsV2Command({ Bucket: bucket }))).Contents?.map((i) => i.Key!).sort() ||
    []
  const meta = async () =>
    (await sql.query('SELECT version FROM mira_installations WHERE installation=$1', [lab.label])).rows[0]
      .version
  const records = async () =>
    (
      await sql.query(
        "SELECT ordinal,object_key,payload FROM mira_records WHERE installation=$1 AND relation='jobs' ORDER BY ordinal",
        [lab.label],
      )
    ).rows
  await sql.query('UPDATE mira_installations SET version=1 WHERE installation=$1', [lab.label])
  const previous: string[] = []
  for (const index of [1, 2]) {
    const at = 'jobs/' + index
    const item = {
      team,
      id: 'legacy-' + index,
      owner: account.user,
      status: 'done',
      answer: '',
      text: '问题' + index,
      files: [],
    }
    const data = JSON.stringify({
      files: index === 1 ? [] : [{ name: '原文件.txt', text: '附件正文' }],
      answer: '旧普通回答' + index,
    })
    const record = {
      team,
      id: item.id,
      user: item.owner,
      session: 'legacy',
      status: 'done',
      updated: 1,
      due: 1,
      body: JSON.stringify(item),
    }
    const ref = objects.reference(team, at, data)
    await objects.save(ref, data)
    previous.push(ref)
    await sql.query(
      "INSERT INTO mira_records(installation,relation,ordinal,team,payload,object_key) VALUES($1,'jobs',$2,$3,$4,$5)",
      [lab.label, index, team, key.seal(at, JSON.stringify({ record, ref })), ref],
    )
  }
  assert.deepEqual(await keys(), previous.sort())
  // Fail at the very last statement after the replacement PUT, before COMMIT.
  await sql.query('ALTER TABLE mira_installations ADD CONSTRAINT simulated_failure CHECK (version=1)')
  await assert.rejects(openStorage(lab.root), /中心存储不可用/)
  assert.equal(await meta(), 1)
  assert.deepEqual((await records()).map((r) => r.object_key).sort(), previous)
  assert.equal((await keys()).length, 3)
  assert.equal((await sql.query('SELECT * FROM mira_object_gc')).rowCount, 1)
  await sql.query('ALTER TABLE mira_installations DROP CONSTRAINT simulated_failure')
  for (let n = 0; n < 2; n++) {
    const next = await openStorage(lab.root)
    try {
      assert.equal(next.session(account.token), account.user)
      assert.equal(await meta(), 2)
      const rows = await records()
      for (const [i, row] of rows.entries()) {
        const { record } = JSON.parse(key.open('jobs/' + row.ordinal, row.payload))
        assert.equal(JSON.parse(record.body).answer, '旧普通回答' + (i + 1))
        assert.ok(!record.body.includes('附件正文'))
      }
      assert.equal(rows[0].object_key, null)
      assert.deepEqual(await keys(), [rows[1].object_key])
      assert.ok(!previous.includes(rows[1].object_key))
      const answer = JSON.parse(
        String(next.db.prepare('SELECT body FROM jobs WHERE id=?').get('legacy-2')!.body),
      )
      assert.deepEqual(answer.files, [{ name: '原文件.txt', text: '附件正文' }])
      assert.equal((await sql.query('SELECT * FROM mira_object_gc')).rowCount, 0)
    } finally {
      await closeStorage(next)
    }
  }
})
