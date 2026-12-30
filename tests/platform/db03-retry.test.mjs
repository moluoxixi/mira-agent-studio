import { stockBinding } from './db03-tool-samples.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { config } from '../../services/gateway/src/config.ts'
import { db03Fixture } from './db03-fixture.mjs'
import { serveGateway } from '../../services/gateway/src/main.ts'
import { basic, data, eventually, random } from '../authorization/support.mjs'
import { startEnterprise } from './db03-enterprise-fixture.mjs'
import { agentId, allow, baseConfig, journey, readyRelease } from './db03-journey.mjs'
import { runNode } from './db03-runtime-helper.mjs'

const enterprise = '/api/v1/enterprise/'
const jobs = '/api/v1/jobs/'
const staff = '/api/v1/staff/'
const tool = 'purchase_fulfillment'
const args = { reference: 'PO-01', sku: 'MILK-01', destination: 'shop', quantity: 2 }

// A business system separate from Mira and the stock MCP. Each role has its own
// application key. Only an actual shipment changes the reserved physical count.
async function supplyChain(t, position) {
  const lane = {
    installation: 'workbench',
    space: 'sales',
    mode: position ? 'position' : 'user',
    actor: position ? 'pos01' : 'admin',
    approver: 'admin',
    ...(position ? { staffId: 'counter' } : {}),
    sku: args.sku,
    destination: args.destination,
    maxQuantity: 5,
    expiresMs: Date.now() + 3600000,
    client: { id: position ? 'warehouse-position' : 'warehouse-buyer', secret: random() },
  }
  const file = join(data(t), 'orders.json')
  let invocations = [],
    receipts = new Map(),
    stock = { purchased: 0, reserved: 0, shipped: 0 }
  const commit = () => {
    writeFileSync(file + '.next', JSON.stringify({ invocations, receipts: [...receipts], stock }), {
      mode: 0o600,
    })
    renameSync(file + '.next', file)
  }
  commit()
  let gate = 'closed'
  const makeServer = () =>
    createServer(async (req, res) => {
      const send = (code, data) => {
        res.writeHead(code, { 'content-type': 'application/json' })
        res.end(JSON.stringify(data))
      }
      if (req.method !== 'POST' || req.headers.authorization !== basic(lane.client.id, lane.client.secret))
        return send(403, {})
      let text = ''
      for await (const chunk of req) text += chunk
      const body = JSON.parse(text)
      const { operationId, step, previousId, args: input } = body
      if (
        !operationId ||
        body.tenant !== 'north' ||
        body.space !== 'sales' ||
        body.actor !== lane.actor ||
        body.mode !== lane.mode ||
        body.staffId !== lane.staffId ||
        body.approver !== lane.approver ||
        !input ||
        Object.keys(args).some((k) => args[k] !== input[k])
      )
        return send(403, {})
      const prior = receipts.get(operationId)
      if (prior && (prior.step !== step || prior.reference !== input.reference)) return send(409, {})
      if (!prior && [...receipts.values()].some((r) => r.reference === input.reference && r.step === step))
        return send(409, {})
      if (req.url === '/purchasing/v1/status') return send(prior ? 200 : 404, prior ?? {})
      if (req.url !== '/purchasing/v1/execute') return send(404, {})
      invocations.push(body)
      if (prior && prior.status !== 'not_delivered') return send(200, prior)
      const PREVIOUS = { reserve: 'purchase', ship: 'reserve' }
      if (
        step !== 'purchase' &&
        (receipts.get(previousId)?.step !== PREVIOUS[step] || receipts.get(previousId)?.status !== 'done')
      )
        return send(409, {})
      let status = 'done'
      if (step === 'purchase') stock.purchased += input.quantity
      else if (step === 'reserve' && stock.purchased - stock.reserved >= input.quantity)
        stock.reserved += input.quantity
      else if (step === 'ship' && stock.reserved >= input.quantity) {
        if (gate === 'closed') status = 'not_delivered'
        else if (gate === 'approved') status = 'approved'
        else {
          stock.reserved -= input.quantity
          stock.shipped += input.quantity
        }
      } else return send(409, {})
      const outcome = {
        operationId,
        step,
        reference: input.reference,
        status,
        revision: (prior?.revision ?? 0) + 1,
      }
      receipts.set(operationId, outcome)
      commit()
      if (step === 'ship' && gate === 'lost') return res.destroy()
      send(200, outcome)
    })
  let server = makeServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return {
    registration: { origin: 'http://127.0.0.1:' + server.address().port, revision: 1, lanes: [lane] },
    get invocations() {
      return invocations
    },
    get stock() {
      return stock
    },
    setGate: (value) => {
      gate = value
    },
    async restart() {
      const port = server.address().port
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      const state = JSON.parse(readFileSync(file, 'utf8'))
      invocations = state.invocations
      receipts = new Map(state.receipts)
      stock = state.stock
      server = makeServer()
      server.listen(port, '127.0.0.1')
      await once(server, 'listening')
    },
    fulfill(operationId) {
      const receipt = receipts.get(operationId)
      assert.equal(receipt.status, 'approved')
      stock.reserved -= args.quantity
      stock.shipped += args.quantity
      receipts.set(operationId, { ...receipt, status: 'done', revision: receipt.revision + 1 })
      commit()
    },
  }
}

async function setup(t, position, viaWeb = false, governance = false) {
  const supply = await supplyChain(t, position)
  let stack
  const { f, provider } = await journey(t, {
    capabilities: ['jobs', 'staff', 'enterprise', ...(governance ? ['governance'] : [])],
    async setup(f) {
      if (governance) allow(f, 'admin', 'governance', 'scan list inspect')
      f.config.tenants[0].staffPrincipals = [{ staffId: 'counter', principal: 'pos01', spaceId: 'sales' }]
      allow(f, 'admin', 'staff', 'admin read supervise assign')
      allow(f, 'reader', 'agents', 'decide')
      stack = await startEnterprise(t, f, {
        subjects: ['reader', 'reviewer', 'pos01'].map((actor) => ({ sub: actor, actor })),
        configure(cfg) {
          cfg.procurement = supply.registration
        },
      })
    },
  })
  const target = await readyRelease(f, {
    purpose: position ? 'staff' : 'chat',
    fields: ['text', 'tools'],
    second: 'reader',
    config: { ...baseConfig, tools: [tool].map(stockBinding) },
  })
  const restart = async () => {
    await f.stop()
    await stack.gateway.close()
    await supply.restart()
    const gateway = await serveGateway(stack.cfg)
    t.after(gateway.close)
    await f.start()
  }
  const web = viaWeb ? await workplace(t, f) : null
  const { basisId, version } = target
  const text = '采购两箱牛奶，预留后发货到本店'
  let jobId, caseId
  if (position) {
    const staffId = 'counter'
    const created = await f.ok(staff + 'create', {
      staffId,
      title: '采购专员',
      supervisor: 'admin',
      requestId: 'create',
      expectedRevision: 0,
    })
    const bound = await f.ok(staff + 'assignments/bind', {
      staffId,
      agentId,
      version,
      basisId,
      mode: 'position',
      expiresMs: Date.now() + 3600000,
      requestId: 'bind',
      expectedRevision: created.revision,
    })
    const open = { staffId, assignmentId: bound.assignmentId, text, expectedRevision: 0 }
    assert.equal(
      (await f.call(staff + 'cases/open', { ...open, requestId: 'trial-write', tool })).status,
      403,
    )
    const trial = await f.ok(staff + 'cases/open', { ...open, requestId: 'trial' })
    assert.equal((await runNode(f, 'node', trial.jobId)).state, 'done')
    await f.ok(staff + 'cases/verify', {
      staffId,
      caseId: trial.caseId,
      jobId: trial.jobId,
      evidence: '已核对试岗交付',
      requestId: 'proof',
      expectedRevision: trial.revision,
    })
    await f.ok(staff + 'hire', {
      staffId,
      caseId: trial.caseId,
      requestId: 'hire',
      expectedRevision: bound.revision,
    })
    const hired = web
      ? await web.open(staffId, text)
      : await f.ok(staff + 'cases/open', { ...open, requestId: 'open', tool })
    jobId = hired.jobId
    caseId = hired.caseId
  } else {
    const job = await f.ok('/api/jobs', {
      agentId,
      basisId,
      submissionId: 'purchase',
      text,
      tool: stockBinding(tool),
    })
    jobId = job.jobId
  }
  const read = async () =>
    position ? (await f.ok(staff + 'cases/read', { caseId })).purchase : f.ok(jobs + 'read', { jobId })
  const attempts = () =>
    f.sql((db) =>
      db
        .prepare(
          'SELECT a.attempt_no,a.attempt_id,r.run_id FROM m_job_attempt a LEFT JOIN m_execution_run r ON r.tenant_id=a.tenant_id AND r.job_id=a.execution_id WHERE a.job_id=? ORDER BY a.attempt_no',
        )
        .all(jobId),
    )
  const firstTwo = () =>
    f.sql((db) =>
      db
        .prepare(
          "SELECT c.call_id,c.operation_id,c.receipt_ref,c.revision,o.price_e8,o.settled_ms,r.amount_e8,r.received_ms FROM m_enterprise_call c JOIN m_outbox o USING(tenant_id,call_id) JOIN m_settlement s ON s.tenant_id=o.tenant_id AND s.origin_key='enterprise/'||o.outbox_id JOIN m_usage_report r ON r.tenant_id=s.tenant_id AND r.origin_key=s.origin_key AND r.revision=s.report_rev WHERE c.job_id=? AND c.step_id IN('purchase','reserve') ORDER BY c.step_id",
        )
        .all(jobId),
    )
  const retry = (expectedRevision, requestId = 'retry') => [
    position ? staff + 'cases/retry' : jobs + 'retry',
    { requestId, expectedRevision, jobId, ...(position ? { caseId } : {}) },
  ]
  assert.equal((await runNode(f, 'node', jobId)).state, 'done')
  const modelCalls = provider.calls.length
  if (web) return { f, web, supply, jobId, caseId, read, attempts, modelCalls, provider }
  const process = async (step) => {
    assert.equal((await read()).purchaseStep, step)
    const intent = { requestId: step, jobId, step, ordinal: 1, tool, args: step === 'purchase' ? args : {} }
    const prepared = await f.ok(enterprise + 'prepare', intent)
    assert.equal(prepared.status, 'confirmation')
    assert.deepEqual(prepared.args, args)
    if (step === 'purchase') {
      await f.reject(409, 'SUBMISSION_CONFLICT', enterprise + 'prepare', {
        ...intent,
        requestId: 'different',
        args: { ...args, quantity: 1 },
      })
    }
    if (step !== 'purchase') {
      assert.equal(
        (
          await f.call(enterprise + 'prepare', {
            ...intent,
            requestId: step + '-altered',
            args: { ...args, quantity: 1 },
          })
        ).status,
        400,
      )
    }
    const previous = supply.invocations.length
    const confirm = {
      requestId: step,
      id: prepared.id,
      decision: 'confirm',
      expectedRevision: prepared.revision,
    }
    assert.equal((await f.call(enterprise + 'confirm', confirm, 'reader')).status, position ? 403 : 404)
    const accepted = await f.ok(enterprise + 'confirm', confirm)
    assert.equal(accepted.status, 'ready')
    assert.equal(
      (
        await f.call(enterprise + 'dispatch', {
          requestId: step,
          id: prepared.id,
          expectedRevision: accepted.revision,
        })
      ).status,
      403,
    )
    assert.deepEqual(await f.ok(enterprise + 'confirm', confirm), accepted)
    await f.reject(409, 'SUBMISSION_CONFLICT', enterprise + 'confirm', { ...confirm, decision: 'reject' })
    await f.reject(409, 'REVISION_CONFLICT', enterprise + 'confirm', { ...confirm, requestId: step + '-old' })
    assert.equal(supply.invocations.length, previous)
    const active = await read()
    assert.equal(active.state, 'queued')
    assert.equal(attempts().at(-1).run_id, null)
    await runNode(f, 'node', active.attemptId)
    assert.equal(supply.invocations.length, previous + 1)
    assert.equal(supply.invocations.at(-1).step, step)
    return { confirm, accepted, id: prepared.id }
  }
  await process('purchase')
  await process('reserve')
  const preserved = firstTwo()
  assert.equal(preserved.length, 2)
  assert.ok(
    preserved.every(
      (row) =>
        row.receipt_ref &&
        row.operation_id &&
        row.settled_ms &&
        row.price_e8 > 0 &&
        row.price_e8 === row.amount_e8 &&
        row.received_ms,
    ),
  )
  assert.deepEqual(supply.stock, { purchased: 2, reserved: 2, shipped: 0 })
  return {
    f,
    supply,
    read,
    retry,
    process,
    attempts,
    firstTwo,
    preserved,
    provider,
    modelCalls,
    jobId,
    caseId,
    restart,
  }
}

for (const position of [false, true]) {
  test(
    'BA37/38 W24 | ' + (position ? 'position' : 'buyer') + ' retries only proven non-delivery, 4 → 5 → 5',
    { timeout: 180000 },
    async (t) => {
      const {
        f,
        supply,
        read,
        retry,
        process,
        attempts,
        firstTwo,
        preserved,
        provider,
        modelCalls,
        jobId,
        caseId,
        restart,
      } = await setup(t, position)
      const { confirm, accepted, id } = await process('ship')
      const failed = await read()
      assert.equal(failed.state, 'failed')
      assert.equal(attempts().length, 4)
      assert.ok(attempts().every((a) => a.run_id))
      const operationId = supply.invocations.at(-1).operationId
      assert.equal(failed.operationId, operationId)
      if (position) {
        const item = await f.ok(staff + 'cases/read', { caseId })
        await f.reject(409, 'REVISION_CONFLICT', staff + 'cases/continue', {
          caseId,
          requestId: 'bypass',
          text: '直接办理',
          expectedRevision: item.revision,
        })
      }
      const before = await f.ok(...retry(failed.revision))
      const fifth = await read()
      assert.equal(fifth.state, 'waiting')
      const inbox = async () => (await f.ok((position ? staff : enterprise) + 'todo', {})).items
      const todo = await inbox()
      assert.equal(todo.length, 1)
      assert.equal(todo[0].state, 'waiting')
      assert.equal(position ? todo[0].caseId : todo[0].jobId, position ? caseId : jobId)
      assert.deepEqual((await f.ok((position ? enterprise : staff) + 'todo', {})).items, [])
      const manager = f.config.tenants[0].members.find((row) => row.actor === 'admin')
      const rights = manager.permissions
      manager.permissions = rights.filter((permission) => permission !== 'enterprise.confirm')
      await f.start()
      assert.deepEqual(await inbox(), [], '当前已无法确认，不再向本人派发确认待办')
      manager.permissions = rights
      await f.start()
      assert.deepEqual(await inbox(), todo)
      assert.equal(supply.invocations.length, 3)
      assert.equal(fifth.callId, id)
      assert.equal(fifth.operationId, operationId)
      assert.equal(attempts().length, 5)
      assert.equal(attempts().at(-1).run_id, null)
      assert.deepEqual(await f.ok(...retry(failed.revision)), before)
      assert.deepEqual(await f.ok(enterprise + 'confirm', confirm), accepted)
      assert.deepEqual(await read(), fifth)
      const reopened = await f.ok(enterprise + 'receipt', { id })
      assert.equal(reopened.status, 'confirmation')
      assert.equal(reopened.operationId, operationId)
      assert.deepEqual(reopened.args, args)
      await f.reject(409, 'REVISION_CONFLICT', enterprise + 'confirm', { ...confirm, requestId: 'obsolete' })
      const approval = { ...confirm, requestId: 'reconfirm', expectedRevision: reopened.revision }
      const result = await f.ok(enterprise + 'confirm', approval)
      assert.equal(result.status, 'ready')
      assert.deepEqual(await f.ok(enterprise + 'confirm', approval), result)
      await restart()
      assert.deepEqual(await f.ok(enterprise + 'confirm', approval), result)
      assert.equal(attempts().length, 5)
      assert.equal(attempts().at(-1).run_id, null)
      assert.equal(supply.invocations.length, 3)
      supply.setGate('open')
      const claims = await Promise.allSettled(['node', 'node2'].map((n) => runNode(f, n, fifth.attemptId)))
      assert.equal(claims.filter((r) => r.status === 'fulfilled' && r.value.state === 'done').length, 1)
      assert.deepEqual(
        attempts().map((a) => a.attempt_no),
        [1, 2, 3, 4, 5],
      )
      assert.ok(attempts().at(-1).run_id)
      assert.deepEqual(
        supply.invocations.map((r) => r.step),
        ['purchase', 'reserve', 'ship', 'ship'],
      )
      assert.equal(supply.invocations.at(-1).operationId, operationId)
      assert.deepEqual(supply.stock, { purchased: 2, reserved: 0, shipped: 2 })
      assert.deepEqual(firstTwo(), preserved)
      const decisions = f.sql((db) =>
        db
          .prepare(
            `SELECT c.member_id AS buyer,i.member_id AS signer,
          c.input_digest=i.input_digest AS matches FROM m_action_confirmation i
          JOIN m_enterprise_call c USING(tenant_id,call_id) WHERE c.job_id=?`,
          )
          .all(jobId),
      )
      assert.equal(decisions.length, 4)
      assert.ok(
        decisions.every(
          (row) =>
            row.buyer === (position ? 'pos01' : 'admin') && row.signer === 'admin' && row.matches === 1,
        ),
      )
      assert.equal(provider.calls.length, modelCalls)
      const receipt = await f.ok(enterprise + 'receipt', { operationId })
      assert.equal(receipt.status, 'succeeded')
      assert.equal(receipt.id, id)
      assert.equal(receipt.jobId, jobId)
      const delivered = await read()
      assert.equal(delivered.state, 'receipt')
      assert.deepEqual(
        (await inbox()).map((item) => item.state),
        ['receipt'],
      )
      if (position)
        await f.ok(staff + 'cases/receipt', {
          caseId,
          jobId,
          expectedRevision: delivered.revision,
          requestId: 'finish',
        })
      else
        await f.ok(jobs + 'resume', {
          jobId,
          expectedRevision: delivered.revision,
          requestId: 'finish',
          receiptOnly: true,
        })
      assert.equal((await read()).state, 'succeeded')
      assert.equal(attempts().length, 5)
      assert.equal(provider.calls.length, modelCalls)
      assert.equal((await f.call(enterprise + 'receipt', { id }, 'reader')).status, position ? 403 : 404)
      assert.equal(supply.invocations.length, 4)
      if (position) {
        const supervisor = f.config.tenants[0].members.find((row) => row.actor === 'admin')
        supervisor.permissions = supervisor.permissions.filter((p) => p !== 'jobs.read')
        await f.start()
        await f.reject(403, 'FORBIDDEN', staff + 'cases/read', { caseId })
        await f.reject(403, 'FORBIDDEN', enterprise + 'receipt', { operationId })
        await f.reject(403, 'FORBIDDEN', enterprise + 'confirm', approval)
      }
    },
  )
}

test(
  'BA37 | lost shipment response is reconciled by original number and never retried',
  { timeout: 150000 },
  async (t) => {
    const { f, supply, read, retry, process, firstTwo, preserved, restart } = await setup(t, false)
    supply.setGate('lost')
    const { id } = await process('ship')
    const unknown = await read()
    assert.notEqual(unknown.state, 'failed')
    assert.equal((await f.call(...retry(unknown.revision))).status, 409)
    await restart()
    const receipt = await f.ok(enterprise + 'receipt', { id })
    assert.equal(receipt.status, 'succeeded')
    assert.equal(receipt.operationId, supply.invocations.at(-1).operationId)
    assert.equal(supply.stock.shipped, 2)
    assert.equal(supply.invocations.length, 3)
    assert.deepEqual(firstTwo(), preserved)
  },
)

test(
  'BA36/37 | enterprise approval is not shipment and a later execution advances only the original receipt',
  { timeout: 150000 },
  async (t) => {
    const { f, supply, read, retry, process, attempts, firstTwo, preserved, restart } = await setup(
      t,
      false,
      false,
      true,
    )
    supply.setGate('approved')
    const { id } = await process('ship')
    const pending = await read()
    assert.equal(pending.state, 'enterprise_pending')
    assert.equal((await f.ok(enterprise + 'receipt', { id })).businessStatus, 'approved')
    assert.equal(supply.stock.shipped, 0)
    assert.equal((await f.call(...retry(pending.revision))).status, 409)
    assert.equal(attempts().length, 4)
    const governance = '/api/v1/governance/'
    await f.ok(governance + 'scan', { requestId: 'pending-shipment' })
    const { incidentId } = (await f.ok(governance + 'list')).items.find(
      (item) => item.category === 'job.enterprise_pending',
    )
    const alert = await f.ok(governance + 'inspect', { incidentId })
    assert.equal(alert.attemptId, pending.attemptId)
    assert.equal(alert.stepId, 'ship')
    assert.equal(alert.callId, id)
    assert.equal(alert.operationId, pending.operationId)
    assert.equal(alert.charges.filter((item) => item.purpose === 'enterprise.' + tool).length, 1)
    supply.fulfill(pending.operationId)
    await restart()
    assert.equal(
      (await f.ok(enterprise + 'receipt', { operationId: pending.operationId })).status,
      'succeeded',
    )
    assert.equal((await read()).state, 'receipt')
    assert.equal(attempts().length, 4)
    assert.equal(supply.invocations.length, 3)
    assert.equal(supply.stock.shipped, 2)
    assert.deepEqual(firstTwo(), preserved)
  },
)

test(
  'BA38/48 | removing a purchasing opening after confirmation blocks shipment at the gateway',
  { timeout: 150000 },
  async (t) => {
    const { f, read, jobId, supply, firstTwo, preserved } = await setup(t, false)
    const input = { requestId: 'ship', jobId, step: 'ship', ordinal: 1, tool, args: {} }
    const item = await f.ok(enterprise + 'prepare', input)
    await f.ok(enterprise + 'confirm', {
      id: item.id,
      requestId: 'confirm',
      decision: 'confirm',
      expectedRevision: item.revision,
    })
    const queued = await read()
    const current = await f.ok(enterprise + 'status', {})
    const opening = current.tools.find((row) => row.tool === tool)
    assert.ok(opening?.enabled)
    opening.enabled = false
    const draft = (
      await f.ok(enterprise + 'policy', {
        op: 'proposeTools',
        requestId: 'freeze',
        version: current.toolVersion,
        tools: current.tools,
      })
    ).pendingTools
    const approve = { op: 'approveTools', requestId: 'review', version: draft.version, digest: draft.digest }
    await f.reject(403, 'FORBIDDEN', enterprise + 'policy', approve)
    await f.ok(enterprise + 'policy', approve, 'reviewer')
    assert.ok(!(await f.ok(enterprise + 'catalog', {})).tools.some((row) => row.tool === tool))
    await runNode(f, 'node', queued.attemptId)
    const refused = await read()
    assert.equal(refused.state, 'failed')
    assert.equal(refused.retryable, false)
    assert.equal((await f.ok(enterprise + 'receipt', { id: item.id })).businessStatus, 'not_authorized')
    assert.equal(supply.invocations.length, 2)
    assert.deepEqual(supply.stock, { purchased: 2, reserved: 2, shipped: 0 })
    assert.deepEqual(firstTwo(), preserved)
    assert.equal(
      f.sql(
        (db) =>
          db
            .prepare('SELECT count(*) AS n FROM m_outbox WHERE call_id=? AND consumed_ms IS NOT NULL')
            .get(item.id).n,
      ),
      0,
    )
  },
)

// A minimal Vue host for this cross-process test. Compile only the named
// production pages and clients. Navigation is observed instead of opening tabs.
async function purchasePages(t, transport, targets) {
  const vue = await import('vue')
  const { compileScript, parse } = await import('vue/compiler-sfc')
  const { default: ts } = await import('typescript')
  const current = vue.ref('business')
  const imports = {
    vue,
    '@lucide/vue': {},
    'naive-ui': {},
    'components/BaseNumber/index.vue': {},
    'components/BaseSelect/index.vue': {},
    'components/TrimInput/index.vue': {},
    '@mira/contracts/tool-binding': await import('@mira/contracts/tool-binding'),
    '@mira/contracts/platform': await import('@mira/contracts/platform'),
    'utils/request/platform': transport,
    'router/navigation': { current, leave: () => true, go: (path) => targets.push(path) },
    'composables/useUi': { ui: vue.reactive({ dirty: false }) },
  }
  const read = (filename) => {
    const source = readFileSync(new URL('../../apps/web/src/' + filename, import.meta.url), 'utf8')
    const text = filename.endsWith('.vue')
      ? compileScript(parse(source, { filename }).descriptor, { id: filename }).content
      : source
    const script = ts.transpileModule(text, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext },
    })
    const exports = {}
    const resolve = (specifier) => {
      const name = (
        specifier.startsWith('.') ? posix.join(posix.dirname(filename), specifier) : specifier
      ).replace(/\.ts$/, '')
      assert.ok(Object.hasOwn(imports, name), 'Unexpected import ' + name)
      return imports[name]
    }
    new Function('exports', 'require', script.outputText)(exports, resolve)
    return exports
  }
  for (const name of [
    'composables/useOperation',
    'modules/management/business/api',
    'modules/management/business/enterprise',
    'modules/management/business/client',
    'modules/workbench/staff/api',
    'modules/workbench/staff/plan',
    'modules/workbench/staff/costs',
    'modules/workbench/staff/client',
  ])
    imports[name] = read(name + '.ts')
  const costPanel = 'modules/workbench/staff/components/PlatformCaseCost/index.vue'
  imports[costPanel] = read(costPanel)
  const noop = () => {},
    node = () => ({})
  const renderer = vue.createRenderer({
    createComment: node,
    createElement: node,
    createText: node,
    insert: noop,
    remove: noop,
    patchProp: noop,
    setText: noop,
    setElementText: noop,
    nextSibling: () => null,
    parentNode: () => null,
  })
  return {
    current,
    imports,
    mount: (filename, props = {}) => {
      const component = read(filename + '.vue').default
      let page
      const app = renderer.createApp({
        setup() {
          page = component.setup(props, { expose: noop, emit: noop })
          return () => null
        },
      })
      app.mount({})
      t.after(() => app.unmount())
      return page
    },
  }
}

// The in-memory renderer uses the real page setup, request validation, session
// headers and HTTP responses. Only relative URLs and the local test login are
// supplied by the harness. Absolute URLs from G and the provider are untouched.
async function workplace(t, f) {
  const transport = await import('../../apps/web/src/utils/request/platform.ts')
  const native = globalThis.fetch,
    requests = [],
    targets = []
  t.mock.method(globalThis, 'fetch', (path, init) => {
    if (typeof path !== 'string' || !path.startsWith('/api/')) return native(path, init)
    const headers = new Headers(init.headers)
    headers.set('Authorization', f.headers('admin').Authorization)
    requests.push(path)
    return native(new URL(path, f.base), { ...init, headers })
  })
  t.after(() => transport.clearPrincipal())
  await transport.refreshPrincipal('sales')
  assert.equal(transport.principal.value.actor, 'admin')
  const ui = await purchasePages(t, transport, targets)
  const checked = async (page) => {
    await eventually(() => !page.busy.value)
    assert.equal(page.error.value, '')
  }
  return {
    requests,
    targets,
    checked,
    async open(staffId, text) {
      const client = ui.imports['modules/workbench/staff/client']
      const employee = (await client.listStaff()).find((person) => person.staffId === staffId)
      const form = await ui.mount('modules/workbench/staff/components/PlatformCases/index', {
        employee,
        manager: true,
        wait: '',
        commit: client.changeStaff,
      })
      form.start('open')
      assert.ok(form.canPurchase.value)
      form.purchase.value = true
      form.text.value = text
      await form.save()
      await checked(form)
      assert.ok(form.file.value.purchase)
      return form.file.value
    },
    async mount(path) {
      ui.current.value = path
      const page = await ui.mount('modules/management/business/pages/platform/index')
      await checked(page)
      return page
    },
    async act(page, action) {
      await page.act(action)
      await checked(page)
    },
  }
}

for (const position of [false, true])
  test(
    'T24 W24 Vue loopback | ' +
      (position ? 'staff' : 'chat') +
      ' confirms each step, reopens the original and closes from receipt',
    { timeout: 180000 },
    async (t) => {
      const { f, web, supply, jobId, caseId, read, attempts, modelCalls, provider } = await setup(
        t,
        position,
        true,
      )
      const path = position ? 'business/staff/' + caseId : 'business/' + jobId
      const page = await web.mount(path)
      assert.equal(page.job.value.jobId, jobId)
      for (const step of ['purchase', 'reserve', 'ship']) {
        assert.equal(page.job.value.purchaseStep, step)
        if (step === 'purchase') {
          page.sku.value = args.sku
          page.destination.value = args.destination
          page.reference.value = args.reference
          page.quantity.value = args.quantity
        } else assert.deepEqual(page.args.value, {})
        await web.act(page, 'prepare')
        assert.equal(page.state.value.next, 'confirm')
        assert.deepEqual({ ...page.receipt.value.args }, args)
        await web.act(page, 'confirm')
        assert.equal(page.state.value.next, 'check')
        assert.equal(attempts().at(-1).run_id, null)
        await runNode(f, 'node', (await read()).attemptId)
        await page.reload()
        await web.checked(page)
      }
      assert.ok(page.canRetry.value)
      const original = page.receipt.value.operationId
      await web.act(page, 'retry')
      assert.equal(page.state.value.next, 'confirm')
      assert.equal(page.receipt.value.operationId, original)
      assert.equal(attempts().length, 5)
      await web.act(page, 'confirm')
      supply.setGate('open')
      await runNode(f, 'node2', (await read()).attemptId)
      const restored = await web.mount(path)
      assert.equal(restored.receipt.value.operationId, original)
      assert.equal(restored.job.value.state, 'receipt')
      await web.act(restored, 'finish')
      assert.equal((await read()).state, 'succeeded')
      const lookup = await web.mount('business')
      lookup.lookup.value = original
      await lookup.search()
      await web.checked(lookup)
      assert.equal(lookup.searched.value.operationId, original)
      assert.equal(lookup.searched.value.businessStatus, 'done')
      assert.equal(supply.stock.shipped, 2)
      assert.equal(provider.calls.length, modelCalls)
      assert.equal(attempts().length, 5)
      assert.equal(web.requests.filter((path) => path === enterprise + 'dispatch').length, 0)
      assert.equal(web.requests.filter((path) => path === enterprise + 'confirm').length, 4)
      assert.equal(
        web.requests.filter((path) => path === (position ? staff + 'cases/retry' : jobs + 'retry')).length,
        1,
      )
      if (!position) assert.deepEqual(web.targets, ['chat/job/' + jobId])
    },
  )

test('BA36 | G rejects a different tenant, space, buyer, role or destination and cannot borrow a stock credential', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['enterprise'] })
  const supply = await supplyChain(t, true)
  const stack = await startEnterprise(t, f, {
    subjects: ['reader', 'reviewer', 'pos01'].map((actor) => ({ actor, sub: actor })),
    configure(cfg) {
      cfg.procurement = supply.registration
    },
  })
  await f.start()
  const { cfg } = stack,
    installation = cfg.installations[0]
  const alias = structuredClone(cfg)
  alias.procurement.lanes[0].client.secret = alias.downstream.secret
  assert.throws(() => config(alias), /ambiguous_procurement/)
  const fallback = structuredClone(cfg)
  fallback.procurement.origin = new URL(cfg.resource).origin
  assert.throws(() => config(fallback), /ambiguous_service/)
  const item = {
    tenant: 'north',
    space: 'sales',
    actor: 'pos01',
    session: random(),
    mode: 'position',
    staffId: 'counter',
    approver: 'admin',
    step: 'purchase',
    tool,
    action: 'procurement.purchase',
    occurrence: 1,
    jobId: 'job',
    attemptId: 'one',
    args,
    callId: 'call',
    permitId: 'permit',
    intentRef: 'intent',
    intentRevision: 1,
    intentExpiresMs: Date.now() + 120000,
    expiresMs: Date.now() + 30000,
    probe: false,
  }
  const send = async (patch, auth = basic(installation.id, installation.secret)) => {
    const response = await fetch(stack.g + '/gateway/v1/invocations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      body: JSON.stringify({ ...item, ...patch }),
    })
    await response.arrayBuffer()
    return response.status
  }
  for (const invalid of [
    { tenant: 'south' },
    { space: 'store' },
    { actor: 'reader' },
    { actor: 'admin', mode: 'user' },
    { approver: 'reader' },
    { staffId: 'other' },
    { args: { ...args, destination: 'other' } },
    { args: { ...args, quantity: 6 } },
    { action: 'procurement.ship' },
    { intentExpiresMs: Date.now() - 1 },
  ])
    assert.equal(await send(invalid), 403)
  assert.equal(await send({}, basic(installation.id, installation.callbackSecret)), 401)
  assert.equal(stack.gdb.prepare('SELECT count(*) AS n FROM procurement_operations').get().n, 0)
  assert.equal(supply.invocations.length, 0)
})
