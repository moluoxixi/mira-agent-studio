import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'

test('DB03 本机 Qwen 试连经 Hono 计量，重开后仍使用已发布版本', { timeout: 180000 }, () => {
  const output = execFileSync(
    process.execPath,
    ['--test', '--test-reporter=tap', '--test-name-pattern=Qwen3.5-2B', 'tests/platform/db03-model.test.mjs'],
    {
      env: {
        ...process.env,
        NODE_TEST_CONTEXT: undefined,
        MIRA_TEST_DB03_BACKEND: 'hono',
        MIRA_TEST_DB03_QWEN: '1',
      },
      encoding: 'utf8',
      timeout: 170000,
    },
  )
  assert.match(output, /^# pass 1$/m)
  assert.match(output, /^# QWEN-LOCAL .*"backend":"hono".*"requests":1,.*"heldE8":0}/m)
})
