import { test } from 'node:test'
import assert from 'node:assert/strict'
import { edge } from './edge.ts'
import { Lab, secret } from './engine.ts'
import { launch } from './web.ts'
import { messageRequest } from '../../apps/api/src/protocols/a2a.ts'

test(
  'APISIX HTTPS 入口直通页面、受限登录、安全 Cookie、A2A 事件与真实隔离工作区',
  { timeout: 265000 },
  async (t) => {
    const lab = new Lab(t)
    const { origin, start } = await edge(lab, lab.tls())
    const web = await launch(lab, { origin })
    const password = secret()
    await web.db.editAccount(web.admin.user, {
      op: 'profile',
      login: 'edge-manager',
      password,
      name: '验收管理员',
    })
    await start(web.local)
    const page = await fetch(origin)
    assert.ok(page.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"))
    assert.match(await page.text(), /Mira/)
    const login = await fetch(origin + '/api/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: 'edge-manager', password }),
    })
    assert.equal(login.status, 200)
    const cookie = login.headers.getSetCookie()[0]
    assert.ok(
      cookie?.startsWith('__Host-mira_session=') &&
        cookie.includes('Secure') &&
        cookie.includes('HttpOnly') &&
        cookie.includes('SameSite=Strict'),
    )
    const auth = { 'Content-Type': 'application/json', Cookie: cookie.split(';')[0], Origin: origin }
    const blocked = await fetch(origin + '/api/state', {
      method: 'POST',
      headers: { ...auth, Origin: 'https://other.example.test' },
      body: '{}',
    })
    assert.equal(blocked.status, 403)
    await blocked.body?.cancel()
    const state = await login.json()
    const agent = state.team.agents[0]
    const stream = await fetch(origin + '/api/a2a/' + web.team + '/' + agent.id, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'SendStreamingMessage',
        id: 1,
        params: messageRequest('小吴周三盘点。'),
      }),
    })
    assert.ok(stream.headers.get('content-type')?.includes('text/event-stream'))
    const events = (await stream.text())
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => JSON.parse(l.slice(6)).result)
    assert.ok(events[0].task.id)
    assert.equal(events.at(-1).statusUpdate.status.state, 'TASK_STATE_COMPLETED')
    const chunks = events.flatMap((e) => (e.artifactUpdate ? [e.artifactUpdate] : []))
    assert.equal(chunks.at(-1)?.lastChunk, true)
    const answer = chunks.reduce((s, x) => (x.append ? s : '') + x.artifact.parts[0].text, '')
    assert.match(answer, /小吴/)
    assert.match(answer, /周三/)
    const gallery = await fetch(origin + '/api/architecture/', { headers: { Cookie: auth.Cookie } })
    assert.equal(gallery.status, 200)
    const html = await gallery.text()
    assert.match(html, /技术设计\/00-项目全景\/01-系统全景\.svg/)
    assert.match(html, /交互设计\/index\.html/)
    const r = web.db.runs(web.team)[0]
    assert.equal(r.isolation?.state, 'released')
    assert.ok(r.isolation?.harnessCompleted)
  },
)
