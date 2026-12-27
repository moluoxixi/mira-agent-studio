import test from 'node:test'
import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { checkpoints } from './checkpoint.ts'

test('SA14–17 · restore only independently verified files and native position in a fresh workspace', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-checkpoint-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const key = randomBytes(32)
  const vault = join(dir, 'vault'),
    original = join(dir, 'node1'),
    next = join(dir, 'node2')
  const scope = 'a'.repeat(64)
  const store = checkpoints(vault, key)
  const position = {
    engine: 'codex' as const,
    threadId: 'original-thread',
    offset: 1,
    format: 'mira-rehearsal-v1' as const,
  }
  store.initialize(original)
  writeFileSync(join(original, 'workspace/旧表.xlsx'), 'demo marker', { mode: 0o600 })
  writeFileSync(join(original, 'artifacts/空'), '', { mode: 0o600 })
  const a = store.save(original, scope, 'candidate1', position)
  assert.equal(a.version, 1)
  assert.throws(() => store.save(original, scope, 'skipped-initial', { ...position, offset: 2 }))
  assert.throws(() => store.save(original, scope, 'skipped-parent', { ...position, offset: 3 }, a))
  assert.equal(existsSync(join(vault, 'skipped-parent')), false)
  assert.equal(readFileSync(join(vault, 'candidate1')).includes('demo marker'), false)
  assert.deepEqual(store.save(original, scope, 'candidate1', position), a)
  rmSync(original, { recursive: true })
  const reopened = checkpoints(vault, key)
  assert.deepEqual(reopened.restore(scope, a, next), position)
  assert.equal(readFileSync(join(next, 'workspace/旧表.xlsx'), 'utf8'), 'demo marker')
  rmSync(join(next, 'workspace/旧表.xlsx'))
  mkdirSync(join(next, 'workspace/deep'), { mode: 0o700 })
  writeFileSync(join(next, 'workspace/deep/库存.xlsx'), Buffer.from([0, 255]), { mode: 0o600 })
  const b = reopened.save(next, scope, 'candidate2', { ...position, offset: 2 }, a)
  assert.equal(b.version, 2)
  assert.throws(() => reopened.restore('b'.repeat(64), b, original))
  assert.throws(() => reopened.restore(scope, { ...b, version: 1 }, original))
  assert.equal(existsSync(original), false)
  reopened.restore(scope, b, original)
  assert.equal(existsSync(join(original, 'workspace/旧表.xlsx')), false)
  assert.deepEqual(readFileSync(join(original, 'workspace/deep/库存.xlsx')), Buffer.from([0, 255]))
  assert.throws(() => reopened.restore(scope, b, original))
  const later = { ...position, offset: 3 }
  const blocked = join(next, 'workspace/alias')
  symlinkSync(join(dir, 'vault'), blocked)
  assert.throws(() => reopened.save(next, scope, 'no-link', later, b))
  rmSync(blocked)
  linkSync(join(next, 'artifacts/空'), blocked)
  assert.throws(() => reopened.save(next, scope, 'no-hard-link', later, b))
  rmSync(blocked)
  writeFileSync(blocked, Buffer.alloc(2097153))
  assert.throws(() => reopened.save(next, scope, 'too-big', later, b))
  chmodSync(join(vault, 'candidate2'), 0o600)
  truncateSync(join(vault, 'candidate2'), 3)
  assert.throws(() => reopened.restore(scope, b, join(dir, 'another')))
  assert.equal(existsSync(join(dir, 'another')), false)
})
