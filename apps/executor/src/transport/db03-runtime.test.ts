import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { digest, uid } from '@mira/server/guards'
import { grantSignature } from '@mira/server/runtime-grant'
import { WorkerLog } from '../journal/worker-log.ts'
import { runRuntimeOnce } from './db03-runtime.ts'

test('执行回执失败只记录操作与状态，响应正文和凭据留在通道内', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mira-receipt-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const config = {
    directory: mkdtempSync(join(root, 'worker-')),
    vault: mkdtempSync(join(root, 'vault-')),
    key: digest(uid()),
    base: 'http://127.0.0.1:4310',
    headers: { Authorization: 'Bearer ' + digest(uid()) },
  }
  let response = Response.json(
    { detail: 'private' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  )
  t.mock.method(globalThis, 'fetch', async () => response)
  await assert.rejects(runRuntimeOnce(config), { status: 503, message: '运行操作未确认 claim (HTTP 503)' })
  response = Response.json({ state: 'idle' })
  await assert.rejects(runRuntimeOnce(config), {
    status: 502,
    message: '运行操作未确认 claim (缺少 no-store)',
  })
})

for (const mode of ['host', 'standalone', 'occupied', 'expired', 'lost acknowledgement']) {
  test('Fast rehearsal · save reserve during allocation · ' + mode, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'mira-fast-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const directory = mkdtempSync(join(dir, 'worker-'))
    const vault = mkdtempSync(join(dir, 'vault-'))
    const compute = mode === 'standalone' ? undefined : mkdtempSync(join(dir, 'compute-'))
    const token = digest(uid())
    const ticket = {
      jobId: uid(),
      runId: uid(),
      instanceId: uid(),
      jobLease: uid(),
      instanceLease: uid(),
      jobEpoch: 1,
      instanceEpoch: 1,
      ownerEpoch: 1,
      writerEpoch: 1,
    }
    const plan = {
      ticket,
      scope: digest(uid()),
      allocationId: 'fast-reserve',
      resourceKey: uid(),
      candidateId: uid(),
      mountId: uid(),
      workspaceId: uid(),
      state: 'creating',
      provider: 'fast',
      engine: 'codex',
      suiteId: 'E3',
      synthetic: true,
      reuse: false,
      revision: 1,
      timeoutSeconds: 1200,
      idleDestroySeconds: 0,
      saveReserveSeconds: 60,
      deadline: 60001,
      instanceExpiresAt: 60001,
      jobExpiresAt: 60001,
    } as const
    const config = {
      directory,
      vault,
      compute,
      jobId: ticket.jobId,
      key: digest(uid()),
      base: 'http://127.0.0.1:4310',
      headers: { Authorization: 'Bearer ' + token },
    }
    const guest = () =>
      readdirSync(dir, { recursive: true, encoding: 'utf8' }).find((name) => name.includes('guest-'))
    let now = 0
    t.mock.method(Date, 'now', () => {
      if (guest()) now = mode === 'expired' ? plan.deadline : 1
      return now
    })
    const outcomes: string[] = []
    const reply = (data: object) => Response.json(data, { headers: { 'Cache-Control': 'no-store' } })
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const op = url.split('/').at(-1)
      if (op === 'claim')
        return reply(
          outcomes.length ? { state: 'idle' } : { ...plan, signature: grantSignature(plan, digest(token)) },
        )
      if (op === 'status') {
        if (outcomes.length) return reply({ state: 'aborted' })
        const path = guest()
        if (mode === 'occupied' && path) writeFileSync(join(dir, path, 'occupied'), '')
        return reply({ state: 'creating' })
      }
      assert.equal(op, 'observe')
      const { outcome, finalRefusal } = JSON.parse(String(init.body))
      outcomes.push(outcome)
      if (outcome === 'unallocated') {
        assert.equal(finalRefusal, true)
        assert.equal(guest(), undefined)
        if (mode === 'lost acknowledgement') throw Error('lost acknowledgement')
        return reply({ state: 'aborted' })
      }
      return reply({ state: 'pending' })
    })
    const pending = mode === 'occupied' || mode === 'expired'
    if (pending) {
      await assert.rejects(runRuntimeOnce(config), { status: 403 })
      assert.ok(guest())
    } else {
      if (mode === 'lost acknowledgement') {
        await assert.rejects(runRuntimeOnce(config), /lost acknowledgement/)
        assert.ok(compute && readdirSync(compute).length === 1)
        assert.deepEqual(await runRuntimeOnce(config), { state: 'idle' })
      } else assert.deepEqual(await runRuntimeOnce(config), { state: 'aborted' })
      assert.equal(guest(), undefined)
      if (compute) assert.deepEqual(readdirSync(compute), [])
    }
    assert.deepEqual(outcomes, [pending ? 'unknown' : 'unallocated'])
    const ledger = new WorkerLog(directory)
    try {
      assert.equal(ledger.read(ticket.runId, plan.scope).state, pending ? 'pending' : 'released')
    } finally {
      ledger.close()
    }
  })
}
