import test from 'node:test'
import assert from 'node:assert/strict'
import type { ChatRequest, RunEvent } from '@mira/contracts/sessions'
import { stream } from '../../apps/web/src/shared/http/stream.ts'
import { setup } from '../helpers/job-events.ts'
import { browserFetch } from '../helpers/browser-fetch.ts'

test('跨端契约 · Nest 试跑 NDJSON 被工作台逐段读取，身份变化后不再启动推理', async (t) => {
  const f = await setup(t)
  browserFetch(t, f.base, f.cookie)
  const input: ChatRequest = { team: f.team, id: f.id, mode: 'draft', rev: 1, text: '测试分段输出' }
  const events: RunEvent[] = []
  const run = (user: string) =>
    stream(user, input, AbortSignal.timeout(5000), (event) => {
      events.push(event)
      if (event.type === 'text') f.finish()
    })
  await run(f.actor.user)
  assert.ok(events.some((event) => event.type === 'start'))
  assert.deepEqual(
    events.filter((e) => e.type === 'text').map((e) => e.text),
    ['文稿开头', '仅本人可见'],
  )
  const done = events.at(-1)
  assert.ok(done?.type === 'done')
  assert.equal(done.text, '文稿开头仅本人可见')
  assert.equal(done.tokens, 17)
  events.length = 0
  await assert.rejects(run('changed-user'), /账号|身份|登录|用户/)
  assert.equal(f.count(), 1)
  assert.deepEqual(events, [])
})
