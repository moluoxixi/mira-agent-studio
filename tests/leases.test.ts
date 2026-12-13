import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Leases } from '../server/leases.ts'

test('重启回收同时核对工作镜像版本、镜像 ID 与实例租约，兼容升级前生成的凭据', async (t) => {
  const current = /LABEL io\.mira\.worker="([^"]+)"/.exec(
    readFileSync(new URL('../deploy/sandbox/Dockerfile', import.meta.url), 'utf8'),
  )![1]
  const image = 'sha256:' + '1'.repeat(64)
  const id = 'a'.repeat(64)
  const dir = mkdtempSync(join(tmpdir(), 'mira-lease-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const removed: string[][] = []
  let active = true
  const docker = async (args: string[]) => {
    if (args[0] === 'ps') return active ? id : ''
    if (args[0] === 'inspect') return JSON.stringify([container])
    removed.push(args)
    active = false
    return ''
  }
  const leases = new Leases(dir, docker)
  const { nonce, receipt } = leases.issue(image)
  const labels = { 'mira-lease': nonce, 'io.mira.worker': current }
  const container = { Id: id, Image: image, Config: { Labels: labels } }
  // A running instance must never sweep its own active worker.
  assert.ok((await leases.reconcile(false)).has(receipt))
  const recovered = new Leases(dir, docker)
  labels['io.mira.worker'] = 'dsh-unknown'
  assert.ok((await recovered.reconcile(false)).has(receipt))
  labels['io.mira.worker'] = current
  container.Image = 'sha256:' + '2'.repeat(64)
  assert.ok((await recovered.reconcile(false)).has(receipt))
  container.Image = image
  labels['mira-lease'] = 'other-instance'
  assert.ok((await recovered.reconcile(false)).has(receipt))
  assert.equal(removed.length, 0)
  labels['mira-lease'] = nonce
  assert.equal((await recovered.reconcile(false)).size, 0)
  active = true
  labels['mira-lease'] = leases.issue(image).nonce
  labels['io.mira.worker'] = 'dsh-0.2.3a3-execd-1.1.0'
  assert.equal((await recovered.reconcile(false)).size, 0)
  assert.deepEqual(removed, [
    ['rm', '-f', id],
    ['rm', '-f', id],
  ])
})
