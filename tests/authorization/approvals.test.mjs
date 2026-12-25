import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspace } from './workbench.mjs'
import { browser, random } from './support.mjs'
import { configureEnvironments, createAgent, createEnvironment } from '../platform/environments-fixture.mjs'
import { backends, user } from '../platform/fixture.mjs'

for (const backend of backends)
  test(backend + ' 执行审批和企业业务审批各自生效，无审批授权的空间管理员不能代签', async (t) => {
    const password = random()
    const { post, b, base, login, s } = await workspace(t, backend, {
      accounts: [
        {
          id: 'reviewer',
          name: '复核人',
          password,
          clients: ['workbench'],
          actions: ['platform.read', 'platform.approve'],
        },
      ],
      setup(f, c) {
        c.subjects.push({ sub: 'reviewer', actor: 'reviewer' })
        f.config.actors.push(user('org', 'REVIEWER', 'reviewer'))
        configureEnvironments(f, backend)
        f.env.MIRA_APPROVAL_POLICY = join(f.dir, 'policy.json')
        writeFileSync(
          f.env.MIRA_APPROVAL_POLICY,
          JSON.stringify({
            version: 1,
            rules: [{ tenant: 'org', team: 'sales', agentId: 'A', assignee: 'reviewer', ttlSeconds: 3600 }],
          }),
          { mode: 0o600 },
        )
      },
    })
    await b.go(await login())
    const ok = async (path, input) => {
      const r = await post(path.slice('/api/'.length), input)
      assert.equal(r.status, 200)
      return r.data
    }
    await createEnvironment({ ok }, 'first', 'opensandbox', 'codex')
    await createAgent({ ok }, 'A', 'first')
    const catalog = (await post('v1/environments/catalog')).data
    assert.equal(catalog.agents[0].releases[0].environmentId, 'first')
    assert.equal(catalog.environments[0].harness, 'codex')
    const submit = await post('v1/conversations/submit', {
      agentId: 'A',
      agentVersion: 1,
      text: '请查库存',
      submissionId: random(),
    })
    assert.equal(submit.data.state, 'approval')
    assert.equal((await post('v1/approvals/pending')).status, 403)
    const other = browser()
    const api = (path, input = {}) => other.go(base + '/api/' + path, input, {}, true)
    const cb = await other.login((await api('oidc')).data.url, 'reviewer', password)
    assert.equal((await other.go(cb.href)).status, 303)
    const gates = (await api('start')).data.authorization
    assert.equal(gates.approve, true)
    assert.equal(gates.configure, false)
    assert.equal((await api('gateway-admin', { op: 'status' })).status, 403)
    assert.equal((await api('v1/environments/catalog')).status, 403)
    const [row] = (await api('v1/approvals/pending')).data.items
    const decision = {
      jobId: row.jobId,
      expectedRevision: row.revision,
      approvalRequestId: row.approvalRequestId,
      commandId: random(),
      decision: 'approve',
    }
    assert.equal((await post('v1/approvals/decide', decision)).status, 403)
    assert.equal((await api('v1/approvals/decide', decision)).data.state, 'queued')
    assert.equal((await api('v1/approvals/decide', decision)).data.state, 'queued')
    assert.equal((await api('v1/approvals/pending')).data.items.length, 0)
    assert.equal(
      (await api('business', { op: 'prepare', action: 'stock.read', id: random(), args: { sku: 'MILK-01' } }))
        .status,
      403,
    )
    assert.equal(s.count('dispatch'), 0)
    assert.equal(s.count('applications'), 0)
  })
