import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildManifest } from '../../scripts/fingerprint.ts'
import { testEnvironment } from '../../scripts/test-suites.ts'

test('工作区与根目录构建的页面逐字节一致，单独更新 Web 仍可核对验收报告', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'mira-build-check-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const base = join(folder, 'base')
  const project = join(folder, 'project')
  const env = testEnvironment()
  execFileSync(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'build', 'apps/web', '--outDir', base, '--logLevel', 'error'],
    { env },
  )
  execFileSync('npm', ['run', 'build', '--workspace', '@mira/web', '--', '--outDir', project], {
    env,
    timeout: 60_000,
  })
  const expected = buildManifest(base)
  const actual = buildManifest(project)
  assert.ok(expected['index.html'])
  assert.equal(actual['index.html'], expected['index.html'])
  assert.deepEqual(actual, expected)
})
