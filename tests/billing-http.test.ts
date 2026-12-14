import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { application } from '../server/http.ts'
import { Store } from '../server/store.ts'
import { emitEvent } from '../server/logs.ts'
import type { Panel, Report } from '../shared/billing.ts'
import type { LogPage, LogRow } from '../shared/logs.ts'
import type { State } from '../shared/types.ts'
import type { InboxBoard, InboxDestination } from '../shared/inbox.ts'

test('COST-05 / LOG-10 / LOG-11 · HTTP 会话隔离、参数、待办与日志导出审计', async (t) => {
  const store = new Store(':memory:', () => [])
  const service = application(store, {
    generate: async () => {
      throw Error('本用例不应调用模型')
    },
  })
  t.after(async () => {
    try {
      await service.closeWorker()
      if (service.listening) await new Promise<void>((resolve) => service.close(() => resolve()))
    } finally {
      store.db.close()
    }
  })
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  const origin = 'http://127.0.0.1:' + (service.address() as AddressInfo).port
  async function post(path: string, body: unknown, cookie = '', status = 200) {
    const response = await fetch(origin + '/api/' + path, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const value = await response.json()
    assert.equal(response.status, status, value.message)
    return { value, session: response.headers.get('set-cookie')?.split(';')[0] || '' }
  }
  const first = await post('start', {})
  const other = await post('start', {})
  const { team, me } = first.value as State
  async function request<T>(
    path: string,
    op: string,
    data: Record<string, unknown> = {},
    session = first.session,
    status = 200,
  ) {
    const result = await post(path, { team: team.id, op, ...data }, session, status)
    return result.value as T
  }
  for (const path of ['billing', 'logs']) {
    await request(path, 'export', {}, '', 401)
    await request(path, 'export', {}, other.session, 403)
  }
  await request('billing', 'report', { days: -2 }, first.session, 400)
  await request('logs', 'list', { filter: { from: 2, to: 1 } }, first.session, 400)
  await request('billing', 'rule.save', {
    reason: '队列响应监测',
    scope: 'team',
    owner: me.id,
    signal: 'offline',
    logSource: 'queue',
    thresholds: [1],
    window: 5,
  })
  const event = emitEvent(store, team.id, { kind: 'system', source: 'queue', status: 'timeout' })
  const pending = await request<Panel>('billing', 'panel')
  const [alert] = pending.alerts
  assert.equal(alert.event, event)
  const billingItems = async () =>
    (await request<InboxBoard>('inbox', 'list')).items.filter((i) => i.category === 'billing')
  const items = await billingItems()
  assert.equal(items.length, 1)
  assert.equal(
    (await request<InboxDestination>('inbox', 'open', { id: items[0].id })).path,
    'usage/alerts/' + alert.id,
  )
  const payload = { id: alert.id, reason: '核查排队请求', revision: 0 }
  await request('billing', 'alert.claim', payload, other.session, 403)
  await request('billing', 'alert.claim', payload)
  await request('billing', 'alert.claim', payload, first.session, 409)
  await request('logs', 'detail', { id: event }, other.session, 403)
  const detail = await request<LogRow>('logs', 'detail', { id: event })
  assert.equal(detail.alerts?.[0].id, alert.id)
  assert.ok(detail.alerts?.[0].claimed)
  await request('billing', 'alert.resolve', { ...payload, revision: 1 })
  assert.equal((await billingItems())[0].title, '运营告警已解决')
  emitEvent(store, team.id, { kind: 'system', source: 'queue', status: 'recovered' })
  assert.equal((await billingItems())[0].title, '运营告警已恢复')
  const page = await request<LogPage>('logs', 'export', { filter: { id: event, kind: 'system' } })
  assert.equal(page.total, 1)
  assert.equal(page.items[0].id, event)
  const report = await request<Report>('billing', 'export')
  assert.equal(report.charges.length, 0)
  const audits = await request<LogPage>('logs', 'list', { filter: { kind: 'audit', q: '导出' } })
  assert.deepEqual(
    audits.items.map((e) => [e.action, e.count, e.actor]),
    [
      ['导出用量账单', 0, me.id],
      ['导出日志', 1, me.id],
    ],
  )
})
