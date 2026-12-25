import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from 'pg'
import { ListObjectsV2Command } from '@aws-sdk/client-s3'
import { Lab } from './engine.ts'
import { central } from './storage.ts'
import { openStorage, closeStorage } from '../../apps/api/src/infrastructure/storage/storage.ts'
import { Envelope, Objects } from '../../apps/api/src/infrastructure/objects/objects.ts'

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
