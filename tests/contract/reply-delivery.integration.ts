import test from 'node:test'
import assert from 'node:assert/strict'
import type { RunEvent } from '@mira/contracts/sessions'
import { emptyConfig } from '@mira/domain/types'
import { setup } from '../helpers/job-events.ts'
import { browserFetch } from '../helpers/browser-fetch.ts'
import { stream } from '../../apps/web/src/shared/http/stream.ts'
import { followJob } from '../../apps/web/src/features/tasks/job-stream.ts'

type Fixture = Awaited<ReturnType<typeof setup>>
function create(f: Fixture, delivery: 'complete' | 'stream') {
  const team = f.team
  const config = { ...emptyConfig('local'), name: '整段交付', prompt: '按要求完成', delivery }
  const id = f.s.execute(f.actor.user, { op: 'agent.save', team, config }) as string
  f.s.execute(f.actor.user, { op: 'agent.publish', team, id, rev: 1, note: '', audience: 'team' })
  return id
}
function request(f: Fixture, accept: string, body: object) {
  return fetch(f.base + '/api/run', {
    method: 'POST',
    signal: AbortSignal.timeout(6000),
    headers: { Accept: accept, Origin: f.base, 'Content-Type': 'application/json', Cookie: f.cookie },
    body: JSON.stringify({ team: f.team, mode: 'live', rev: 1, text: '请回答', ...body }),
  })
}

test('整段交付 · 正式订阅可见真实模型进度，任务快照和 SSE 在交付前均无正文，重连不重复推理', async (t) => {
  const f = await setup(t)
  const agent = create(f, 'complete')
  const { id } = await f.send({ agent })
  browserFetch(t, f.base, f.cookie)
  const seen: string[] = []
  const bodies: string[] = []
  let finish = false
  let cursor = 0
  const subscribe = (after: number) =>
    followJob(f.team, id, f.actor.user, after, AbortSignal.timeout(5500), {
      online() {},
      end() {},
      reset() {
        assert.fail('不应重置')
      },
      revoked() {
        assert.fail('当前授权有效')
      },
      event(e) {
        if (e.activity) seen.push(e.activity.phase)
        if (e.activity?.phase === 'generating') {
          cursor = e.seq
          const item = f.read(id)
          assert.equal(item.status, 'running')
          assert.equal(item.answer, '')
          assert.equal(item.evidence?.length || 0, 0)
          assert.equal(bodies.length, 0)
          finish = true
          f.finish()
        }
      },
      answer(frame) {
        if (frame.text) {
          assert.ok(finish)
          bodies.push(frame.text)
        }
      },
    })
  await subscribe(0)
  assert.deepEqual(seen, ['model', 'generating', 'verify'])
  assert.deepEqual(bodies, ['文稿开头仅本人可见'])
  assert.equal(f.read(id).status, 'done')
  assert.ok(cursor)
  await subscribe(cursor)
  assert.equal(f.count(), 1)
  assert.equal(bodies.at(-1), f.read(id).answer)
})

test('整段交付 · 试跑能临时切换，配置不变，正式调用不能覆盖版本设置', async (t) => {
  const f = await setup(t)
  const id = create(f, 'complete')
  const denied = await request(f, 'application/json', { id, previewDelivery: 'stream' })
  assert.equal(denied.status, 400)
  assert.equal(f.count(), 0)
  browserFetch(t, f.base, f.cookie)
  const events: RunEvent[] = []
  const run = (previewDelivery?: 'complete' | 'stream') =>
    stream(
      f.actor.user,
      { id, team: f.team, mode: 'draft', rev: 1, text: '请回答', previewDelivery },
      AbortSignal.timeout(5500),
      (e) => {
        events.push(e)
        if (e.type === 'phase' && e.phase === 'generating') f.finish()
      },
    )
  await run()
  const final = events.at(-1)
  assert.ok(final?.type === 'done')
  assert.equal(
    events.some((e) => e.type === 'text'),
    false,
  )
  assert.equal(events.at(-2)?.type, 'context')
  events.length = 0
  await run('stream')
  assert.equal(
    events
      .filter((e) => e.type === 'text')
      .map((e) => e.text)
      .join(''),
    final.text,
  )
  assert.equal(
    f.s.space(f.actor.user, f.team).team.agents.find((a) => a.id === id)?.draft.delivery,
    'complete',
  )
})

test('交付协议 · 普通调用一次拿到核验后的结果，试跑 SSE 和旧 NDJSON 输出等价', async (t) => {
  const f = await setup(t)
  f.finish()
  const res = await request(f, 'application/json', { id: f.id })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') || '', /^application\/json/)
  const answer = await res.json()
  assert.equal(answer.type, 'done')
  assert.equal(answer.text, '文稿开头仅本人可见')
  assert.ok(answer.runId)
  const sse = await request(f, 'text/event-stream', { id: f.id })
  assert.match(sse.headers.get('content-type') || '', /^text\/event-stream/)
  const raw = await sse.text()
  assert.match(raw, /event: phase\ndata: /)
  const lines = await request(f, 'application/x-ndjson', { id: f.id })
  assert.match(lines.headers.get('content-type') || '', /^application\/x-ndjson/)
  const events = (await lines.text())
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  assert.equal(events.at(-1).text, answer.text)
  assert.equal(
    events
      .filter((e) => e.type === 'text')
      .map((e) => e.text)
      .join(''),
    answer.text,
  )
})
