import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { localDocker, runnerReceipt } from '@mira/executor/runner/controller'
import { dockerEnv, offlineContainerArgs } from '@mira/executor/runner/sandbox'
import { digest } from '@mira/server/guards'

type Snapshot = {
  threadId: string
  offset: number
  format: string
  path: string
  sha256: string
  body: string
}
const first = JSON.stringify({ system: '', history: [], text: 'prior-entry-815 stock 8' })
const next = JSON.stringify({ system: '', history: [], text: 'current-entry-650 private stock 6' })

function native(engine: string, payload: string, text: string, previous?: Snapshot, blocked = false) {
  const { host, config } = localDocker()
  const image = JSON.parse(readFileSync(runnerReceipt, 'utf8')).image
  assert.match(image, /^sha256:[0-9a-f]{64}$/)
  const stage = process.env.MIRA_ACCEPTANCE_ID
  if (stage !== undefined) assert.match(stage, /^[a-f0-9]{32}$/)
  const code = readFileSync(new URL('../../apps/executor/sandbox/native.py', import.meta.url), 'utf8')
  const args = [
    'run',
    '--pull=never',
    '-i',
    '--rm',
    ...offlineContainerArgs,
    ...(stage ? ['--label', 'io.mira.acceptance=' + stage] : []),
    '--tmpfs',
    '/mnt/mira:rw,nosuid,nodev,noexec,size=16m,uid=65532,gid=65532,mode=0700',
    '--tmpfs',
    '/data/mira/' + engine + ':rw,nosuid,nodev,noexec,size=128m,uid=65532,gid=65532,mode=0700',
    ...(engine === 'dsh'
      ? ['--tmpfs', '/data/mira/dsh/.cache:rw,nosuid,nodev,exec,size=112m,uid=65532,gid=65532,mode=0700']
      : []),
    image,
    'python',
    '-IBuc',
    code,
  ]
  const input = [
    { engine, previous },
    { type: 'turn', protocol: 1, n: 1, payload, plan: false },
    { type: 'result', text, tokens: 1 },
  ]
  const child = spawnSync('docker', args, {
    input: input.map((s) => JSON.stringify(s) + '\n').join(''),
    env: dockerEnv(host, config),
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 2 * 1024 * 1024,
  })
  const frames = child.stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((row) => JSON.parse(row))
  if (blocked) {
    assert.equal(child.status, 70)
    assert.deepEqual(
      frames.map((frame) => frame.type),
      ['error'],
    )
    return
  }
  assert.equal(child.status, 0, 'native recovery failed ' + frames.at(-1)?.stage)
  assert.deepEqual(
    frames.map((row) => row.type),
    ['ready', 'observed', 'generate', 'done'],
  )
  const [ready, observed, generate, done] = frames
  assert.equal(ready.engine, engine)
  assert.equal(ready.native, true)
  assert.equal(ready.resumed, !!previous)
  assert.deepEqual(observed.user, previous ? [digest(first), digest(next)] : [digest(first)])
  assert.deepEqual(observed.assistant, previous ? [digest('old answer 8')] : [])
  assert.equal(generate.digest, digest(payload))
  assert.equal(done.text, text)
  assert.equal(done.checkpoint.offset, previous ? 2 : 1)
  assert.equal(done.checkpoint.threadId, ready.threadId)
  if (previous) assert.equal(previous.threadId, ready.threadId)
  return done.checkpoint as Snapshot
}

for (const engine of ['codex', 'dsh'])
  test('SA31–36 · native ' + engine + ' reopens the same approved thread after destroying its home', () => {
    const saved = native(engine, first, 'old answer 8')!
    native(engine, next, 'final answer 6', saved)
    native(engine, next, 'not allowed', { ...saved, threadId: 'wrong-thread' }, true)
    native(engine, next, 'not allowed', { ...saved, path: 'credentials.json' }, true)
    native(engine, next, 'not allowed', { ...saved, offset: 22 }, true)
    native(engine, next, 'not allowed', { ...saved, sha256: '0'.repeat(64) }, true)
  })
