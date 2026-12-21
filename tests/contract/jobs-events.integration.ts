import { browserFetch } from '../helpers/browser-fetch.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { setup } from '../helpers/job-events.ts'
import { followJob, historyPage } from '../../apps/web/src/features/tasks/job-stream.ts'
import type { JobEvent } from '@mira/contracts/jobs/events'
import { status, type ApiProblem } from '@mira/contracts/http'

// Supply only the browser's origin and cookie jar. Routing, event encoding, parsing,
// cursor recovery and revocation use the shipped Nest adapter and web subscriber.
test('跨端契约 · 真实 Nest SSE、Web 实时增量、补读游标和撤回后的错误响应保持一致', async (t) => {
  const fixture = await setup(t)
  const { actor, team, base, cookie } = fixture
  const { id, session } = await fixture.send()
  browserFetch(t, base, cookie)
  const seen: JobEvent[] = []
  let text = '',
    closed = 0,
    expired = 0,
    opened = 0
  const callbacks = {
    online() {
      opened++
    },
    event(e: JobEvent) {
      seen.push(e)
    },
    answer(f: { text: string }) {
      text += f.text
      fixture.finish()
    },
    end() {
      closed++
    },
    revoked() {
      expired++
    },
    reset() {
      assert.fail('有效游标不应重置')
    },
  }
  const follow = (after: number) =>
    followJob(team, id, actor.user, after, AbortSignal.timeout(7000), callbacks)
  await follow(0)
  assert.equal(opened, 1)
  assert.equal(closed, 1)
  assert.equal(expired, 0)
  assert.equal(text, '文稿开头仅本人可见')
  assert.equal(seen[0].type, 'created')
  assert.equal(seen.at(-1)?.type, 'done')
  const cursor = seen[1].seq
  const history = await historyPage(team, id, actor.user, cursor, AbortSignal.timeout(4000))
  assert.deepEqual(history.events, seen.slice(2))
  assert.equal(history.head, seen.at(-1)?.seq)
  assert.doesNotMatch(JSON.stringify(history), /文稿开头|机密问题|仅本人可见/)
  seen.length = 0
  await follow(cursor)
  assert.deepEqual(history.events, seen)
  assert.equal(closed, 2)
  assert.equal(fixture.count(), 1)
  const invalid = await fixture.get(id, '?after_seq=-1')
  assert.equal(invalid.status, 400)
  assert.match(((await invalid.json()) as ApiProblem).message, /游标/)
  assert.equal((await fixture.post({ op: 'delete', session })).status, 200)
  const denied = await fixture.get(id)
  assert.equal(denied.status, status.forbidden)
  const problem = (await denied.json()) as ApiProblem
  assert.ok(problem.message)
  assert.doesNotMatch(JSON.stringify(problem), /机密问题|文稿开头/)
  await follow(cursor)
  assert.equal(expired, 1)
  assert.equal(opened, 2)
})
