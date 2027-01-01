import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { acquireInstance } from './instance.ts'

test('同一数据目录只允许一个任务执行器，释放后可重新启动', (t) => {
  const dir = mkdtempSync(resolve(tmpdir(), 'mira-instance-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const first = acquireInstance(dir)
  try {
    assert.throws(() => acquireInstance(dir), /已有 Mira 服务/)
  } finally {
    first.close()
  }
  const next = acquireInstance(dir)
  next.close()
})
