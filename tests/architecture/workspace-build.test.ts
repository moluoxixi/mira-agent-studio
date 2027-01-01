import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildManifest } from '../../tools/build/fingerprint.ts'
import { testEnvironment } from '../../tools/verify/test-suites.ts'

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

test('单独构建门户只带上声明的 Node 包和它的依赖，不要求先构建控制面', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'mira-portal-build-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  execFileSync('npm', ['run', 'build', '--workspace', '@mira/portal'], {
    env: { ...testEnvironment(), MIRA_ACCEPTANCE_BUILD: folder },
    timeout: 60_000,
  })
  const files = buildManifest(folder)
  assert.ok(files['apps/portal/dist/main.js'])
  assert.ok(files['packages/server/dist/authority.js'])
  assert.ok(files['packages/contracts/dist/execution.js'])
  assert.deepEqual([...new Set(Object.keys(files).map((path) => path.split('/dist/')[0]))].sort(), [
    'apps/portal',
    'packages/contracts',
    'packages/server',
  ])
})
