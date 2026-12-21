import assert from 'node:assert/strict'
import { allowDestination } from '../fixtures/allow-destination.ts'
import { confirmEmployeeTrial } from '../helpers/employee-trial.ts'
import { test } from 'node:test'
import { prepareSSO } from './sso.ts'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { createServer } from 'node:http'
import { Lab, until, listen, close, secret } from './engine.ts'
import { launch, type Actor } from './web.ts'
import { inventory } from './inventory.ts'
import { contextForge } from './forge.ts'
import { fetchContext } from '../../apps/api/src/modules/mcp/mcp.ts'
import { emptyConfig } from '@mira/domain/types'
import { authorization } from '../../apps/api/src/modules/connections/registry.ts'
import { messageRequest, remoteCard } from '../../apps/api/src/protocols/a2a.ts'
import { traceKey, spanKey } from '../../apps/api/src/infrastructure/telemetry/telemetry.ts'
import { digest } from '../../apps/api/src/domain/core.ts'

test(
  'Keycloak 登录、按提交人换票、MCP 数据源逐人核权、平台审批与本机隔离推理',
  { timeout: 360000 },
  async (t) => {
    const lab = new Lab(t)
    const { issuer, start, env, session, clientSecret } = await prepareSSO(lab, lab.tls())
    const jwks = createRemoteJWKSet(new URL(issuer + '/protocol/openid-connect/certs'))
    const acl = new Map<string, string>()
    const verify = async (bearer: string) => {
      const { payload } = await jwtVerify(bearer, jwks, {
        algorithms: ['RS256'],
        issuer,
        audience: 'stock',
        requiredClaims: ['sub', 'iat', 'exp', 'azp'],
      })
      assert.equal(payload.azp, 'mira-web')
      assert.ok(payload.exp! - payload.iat! <= 300)
      assert.ok(payload.aud === 'stock' || (Array.isArray(payload.aud) && payload.aud.length === 1))
      return payload.sub!
    }
    const references = new Map<string, { subject: string; until: number }>()
    const service = await inventory(lab, verify, acl, references)
    Object.assign(process.env, { ...env, MIRA_KEYCLOAK_ROUTES: JSON.stringify({ stock: service.url }) })
    const web = await launch(lab, { inviteOnly: true })
    await start(web.base)
    // The fixture exercises the OIDC code flow using two throw-away local realm users.
    // No external accounts, persistent browser sessions, or password grant are used.
    async function login(username: string): Promise<Actor> {
      const code = web.db.execute(web.admin.user, { op: 'invite', role: 'member', team: web.team })
      const token = await session(web.base, username, code)
      const user = web.db.session(token)!
      assert.ok(user && web.db.profile(user).sso)
      return { user, token }
    }
    const owner = await login('manager'),
      reader = await login('clerk')
    assert.notEqual(owner.user, reader.user)
    const team = String(web.db.execute(owner.user, { op: 'team.create', name: '企业试用团队' }))
    process.env.MIRA_OPERATORS = owner.user
    const operator = web.api(team, owner),
      member = web.api(team, reader)
    await member.act({ op: 'team.join', code: await operator.act({ op: 'invite', role: 'member' }) })
    const ownerId = web.db.identity(owner.user, team, undefined, digest(owner.token))
    const readerId = web.db.identity(reader.user, team, undefined, digest(reader.token))
    assert.equal(readerId.issuer, issuer)
    acl.set(ownerId.subject!, '92')
    acl.set(readerId.subject!, '37')
    const source = await operator.act({
      op: 'connector.save',
      kind: 'mcp',
      url: service.url,
      name: '企业库存服务',
      target: 'stock',
    })
    const tool = await operator.grant(source, true)
    const config = {
      ...emptyConfig('local'),
      name: '库存核对员',
      prompt: '只回复本次查询返回的商品编码和库存数量，保留阿拉伯数字和单位。',
      services: [tool],
    }
    const id = await operator.act({ op: 'agent.save', config })
    await operator.act({ op: 'agent.publish', id, rev: 1, audience: 'team', note: '首次试用' })
    const input = {
      op: 'send',
      agent: id,
      v: 1,
      text: '请查询 C58 的库存',
      operation: { service: tool.id, cap: tool.caps[0], args: { code: 'C58' } },
      confirmed: true,
    }
    async function submit() {
      const task = await member.call('jobs', input)
      assert.ok((await operator.call('jobs', { op: 'list' })).approvals.some((j: any) => j.id === task.id))
      await member.call('jobs', { op: 'approve', id: task.id }, 403)
      await operator.call('jobs', {
        op: 'approve',
        id: task.id,
        proof: (await operator.call('jobs', { op: 'inspect', id: task.id })).proof,
      })
      return member.job(task)
    }
    const result = await submit()
    assert.equal(result.status, 'done', result.error)
    assert.match(result.answer, /37/)
    assert.doesNotMatch(result.answer, /92/)
    assert.deepEqual(service.calls, [{ subject: readerId.subject, code: 'C58', allowed: true }])
    acl.delete(readerId.subject!)
    const denied = await submit()
    assert.equal(denied.status, 'error')
    assert.ok(!denied.answer && service.calls.length === 2 && !service.calls[1].allowed)
    await t.test('数字员工不会借用主管或审批人的企业身份，个人委托按本人换票并响应撤权', async () => {
      const { id: staff } = await operator.call('staff', {
        op: 'profile',
        stamp: (await operator.state()).staffStamp,
        name: '库存复核员',
        department: '运营',
        title: '库存复核',
        duties: '查询库存，给出商品编码和数量。',
        manager: reader.user,
        agents: [id],
        tools: [{ service: tool.id, cap: tool.caps[0], field: 'code', values: ['C58'] }],
      })
      await confirmEmployeeTrial((x) => member.call('staff', x), staff, id)
      await operator.call('staff', { op: 'status', staff, status: 'active', rev: 1 })
      async function checkStock(lane: 'post' | 'personal', nonce: string) {
        const { id: caseId } = await member.call('staff', {
          ...input,
          op: 'create',
          title: '库存检查',
          lane,
          staff,
          deadline: Date.now() + 600000,
          nonce,
        })
        const read = () => member.call('staff', { op: 'detail', staff, id: caseId })
        const waiting = await read()
        assert.equal(waiting.jobStatus, 'approval')
        await operator.call('jobs', {
          op: 'approve',
          id: waiting.job,
          proof: (await operator.call('jobs', { op: 'inspect', id: waiting.job })).proof,
        })
        return until(
          '等待岗位库存查询',
          async () => {
            const done = await read()
            return done.status === 'working' ? undefined : done
          },
          90000,
          250,
        )
      }
      acl.set(readerId.subject!, '37')
      const count = service.calls.length
      const blocked = await checkStock('post', 'staff-no-oidc')
      assert.equal(blocked.status, 'failed')
      assert.equal(service.calls.length, count)
      const missing = await checkStock('personal', 'employee-no-attestation')
      assert.equal(missing.status, 'failed')
      assert.equal(service.calls.length, count)
      const key = secret()
      const issuerService = createServer(async (req, res) => {
        let body = ''
        for await (const chunk of req) body += chunk
        const { binding, subject, target, resource, actor, delegation, invocation } = JSON.parse(body)
        if (
          req.headers.authorization !== 'Bearer ' + key ||
          subject !== readerId.subject ||
          actor !== reader.user ||
          resource !== service.url ||
          target !== 'stock' ||
          delegation.employeeId !== staff ||
          delegation.by !== reader.user ||
          delegation.jobId !== invocation.job ||
          delegation.lane !== 'personal' ||
          delegation.operation.cap !== tool.caps[0] ||
          invocation.cap !== tool.caps[0] ||
          !invocation.operation ||
          delegation.until <= Date.now()
        )
          return void res.writeHead(403).end()
        const reference = secret(),
          until = Math.min(delegation.until, Date.now() + 45000)
        references.set(reference, { subject, until })
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            binding,
            subject,
            resource,
            actor,
            audience: target,
            reference,
            until,
            allowed: true,
          }),
        )
      })
      process.env.MIRA_DELEGATION_URL = await listen(issuerService)
      process.env.MIRA_DELEGATION_KEY = key
      lab.after(() => close(issuerService))
      const personal = await checkStock('personal', 'employee-reader')
      assert.equal(personal.status, 'review', personal.outputs[0]?.error)
      assert.equal(references.size, 0)
      assert.match(personal.outputs[0].answer, /37/)
      assert.doesNotMatch(personal.outputs[0].answer, /92/)
      assert.deepEqual(service.calls.at(-1), { subject: readerId.subject, code: 'C58', allowed: true })
      await operator.call('staff', { op: 'detail', staff, id: personal.id }, 403)
      acl.delete(readerId.subject!)
      const revoked = await checkStock('personal', 'employee-revoked')
      assert.equal(revoked.status, 'failed')
      assert.equal(revoked.outputs[0].answer, undefined)
      assert.deepEqual(service.calls.at(-1), { subject: readerId.subject, code: 'C58', allowed: false })
      assert.equal(service.calls.length, count + 2)
    })
    await t.test(
      '两人经同一 ContextForge 和 Keycloak 访问库存，各取本人数字，业务撤权立即生效',
      async (sub) => {
        const personal = new Map([
          [ownerId.subject!, '86'],
          [readerId.subject!, '42'],
        ])
        const gateway = await contextForge(new Lab(sub), sub, { verify, acl: personal })
        process.env.MIRA_KEYCLOAK_ROUTES = JSON.stringify({ stock: gateway.url })
        try {
          const ref = await operator.act({
            op: 'connector.save',
            kind: 'mcp',
            url: gateway.url,
            key: gateway.access,
            target: 'stock',
            viaContextForge: true,
            name: '按人授权的门店网关',
          })
          const selected = await operator.grant(ref, true)
          const endpoint = web.db.registry.get(team, ref)!
          const source = web.db.space(reader.user, team).team.services.find((s) => s.id === selected.id)!
          const read = async (actor: typeof readerId) => {
            const output = await fetchContext(
              team,
              source,
              source.capabilities,
              { service: selected.id, cap: selected.caps[0], args: { code: 'C58' } },
              AbortSignal.timeout(30000),
              () => {},
              { actor, endpoint },
            )
            assert.equal(output.length, 1)
            return output[0].text
          }
          const [a, b] = await Promise.all([read(ownerId), read(readerId)])
          assert.match(a, /86/)
          assert.doesNotMatch(a, /42/)
          assert.match(b, /42/)
          assert.doesNotMatch(b, /86/)
          assert.equal(gateway.upstream.calls.length, 2)
          assert.equal(new Set(gateway.upstream.calls.map((c) => c.subject)).size, 2)
          personal.delete(readerId.subject!)
          await assert.rejects(read(readerId))
          assert.deepEqual(gateway.upstream.calls.at(-1), {
            subject: readerId.subject,
            code: 'C58',
            allowed: false,
          })
          assert.match(await read(ownerId), /86/)
          assert.equal(gateway.upstream.calls.length, 4)
          assert.ok(
            !JSON.stringify([await member.state(), await operator.state(), a, b]).includes(gateway.access),
          )
        } finally {
          process.env.MIRA_KEYCLOAK_ROUTES = JSON.stringify({ stock: service.url })
        }
      },
    )
    const profile = await member.state()
    assert.ok(!JSON.stringify(profile).includes(clientSecret))
    await member.call('platform', { op: 'selfcheck' }, 403)
    const receipt = await operator.call('platform', { op: 'selfcheck' })
    assert.ok(receipt.policyChecked && receipt.harnessCompleted && receipt.state === 'released')
    const peerConfig = {
      ...emptyConfig('local'),
      name: '外部协作试用',
      prompt: '提取核验编号，只回复四位数字。',
    }
    const agent = await operator.act({ op: 'agent.save', config: peerConfig })
    await operator.act({ op: 'agent.publish', id: agent, rev: 1, audience: 'team', note: '允许协作' })
    const url = web.base + '/api/a2a/' + team + '/' + agent
    process.env.MIRA_A2A_CALLERS = JSON.stringify({ 'mira-web': [team + '/' + agent] })
    process.env.MIRA_A2A_AUDIENCE = 'mira-peer'
    process.env.MIRA_KEYCLOAK_ROUTES = JSON.stringify({ stock: service.url, 'mira-peer': url })
    const ep = await operator.act({
      op: 'connector.save',
      kind: 'a2a',
      url,
      name: '核验协作',
      target: 'mira-peer',
    })
    const dest = await remoteCard(web.db.registry.get(team, ep)!, readerId, AbortSignal.timeout(10000))
    assert.ok(dest.card.capabilities?.streaming)
    const wrong = await fetch(web.base + '/api/a2a/' + team + '/' + id + '/.well-known/agent-card.json', {
      headers: dest.auth,
    })
    assert.equal(wrong.status, 403)
    await wrong.body?.cancel()
    const inbound = await fetch(url, {
      method: 'POST',
      headers: { ...dest.auth, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      signal: AbortSignal.timeout(120000),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'peer',
        method: 'SendStreamingMessage',
        params: messageRequest('核验编号为 3086，输出编号。'),
      }),
    })
    assert.equal(inbound.status, 200)
    assert.ok(inbound.headers.get('content-type')?.includes('text/event-stream'))
    const frames = (await inbound.text())
      .split('\n')
      .filter((x) => x.startsWith('data: '))
      .map((x) => JSON.parse(x.slice(6)).result)
    assert.ok(frames[0].task.id)
    assert.equal(frames.at(-1).statusUpdate.status.state, 'TASK_STATE_COMPLETED')
    const chunks = frames.filter((x) => x.artifactUpdate).map((x) => x.artifactUpdate)
    assert.ok(chunks.at(-1).lastChunk)
    assert.match(chunks.map((x) => x.artifact.parts[0].text).join(''), /3086/)
    assert.equal(web.db.runs(team)[0].user, reader.user)
    // A separate Mira installation with its own database, queue, membership and
    // workspaces resolves the same verified identity to a different local account.
    const remote = await launch(new Lab(t), { inviteOnly: true })
    const other = remote.team
    const action = (body: Record<string, any>) =>
      String(remote.db.execute(remote.admin.user, { team: other, ...body, op: body.op }))
    const peer = action({ op: 'agent.save', config: peerConfig })
    action({ op: 'agent.publish', id: peer, rev: 1, audience: 'team', note: '接受授权委派' })
    const target = remote.db.federated(
      issuer,
      readerId.subject!,
      '协作成员',
      action({ op: 'invite', role: 'member' }),
    )
    assert.notEqual(target.user, reader.user)
    const external = remote.base + '/api/a2a/' + other + '/' + peer
    process.env.MIRA_A2A_CALLERS = JSON.stringify({ 'mira-web': [other + '/' + peer] })
    process.env.MIRA_A2A_TRACING = '1'
    process.env.MIRA_KEYCLOAK_ROUTES = JSON.stringify({ stock: service.url, 'mira-peer': external })
    const entry = await operator.act({
      op: 'connector.save',
      kind: 'a2a',
      url: external,
      name: '独立站点协作',
      target: 'mira-peer',
    })
    const version = web.db.registry.get(team, entry)!.at
    await allowDestination((x) => operator.call('egress', x), entry, 'peer')
    const root = await operator.act({
      op: 'agent.save',
      config: { ...peerConfig, name: '核对汇总', links: [{ id: entry, v: version, brief: '提取核验编号' }] },
    })
    await operator.act({ op: 'agent.publish', id: root, rev: 1, audience: 'team', note: '允许委派' })
    const linked = await member.job(
      await member.call('jobs', { op: 'send', agent: root, v: 1, text: '核验编号为 3061，请按原样提取。' }),
    )
    assert.equal(linked.status, 'done', linked.error)
    assert.ok(linked.collaborators?.[0].text.includes('3061'))
    const child = web.db.runs(team).find((r) => r.parent === linked.runId)!
    const delegate = remote.db.runs(other)[0]
    assert.ok(child && child.modelId === 'a2a' && child.status === 'done')
    assert.equal(delegate.user, target.user)
    assert.equal(delegate.telemetryId, traceKey(linked.runId!))
    assert.equal(delegate.parentSpan, spanKey(child.id))
    assert.ok(delegate.isolation?.harnessCompleted && delegate.isolation.state === 'released')
    action({ op: 'member.remove', id: target.user })
    const deniedPeer = await member.job(
      await member.call('jobs', { op: 'send', agent: root, v: 1, text: '核验编号为 3724。' }),
    )
    assert.equal(deniedPeer.status, 'error')
    assert.equal(remote.db.runs(other).length, 1)
    await member.call('logout')
    await assert.rejects(
      authorization({ target: 'stock', team, url: service.url }, readerId, AbortSignal.timeout(5000)),
      /失效/,
    )
    const rows = web.db.runs(team)
    assert.equal(rows.filter((r) => !r.staffCase).length, 7)
    const staffRuns = rows.filter((r) => r.staffCase && r.commissionedBy === reader.user)
    assert.equal(staffRuns.length, 5)
    assert.equal(staffRuns.filter((r) => r.status === 'done').length, 2)
    assert.equal(staffRuns.filter((r) => r.status === 'error').length, 3)
    assert.ok(
      rows
        .filter((r) => r.modelId !== 'a2a')
        .every((r) => r.isolation?.state === 'released' && r.isolation.policyChecked),
    )
    assert.ok(!JSON.stringify(rows).includes('eyJ'))
  },
)
