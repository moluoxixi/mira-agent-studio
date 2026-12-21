import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { Lab, docker, until } from './engine.ts'
import { digest } from '../../apps/api/src/domain/core.ts'
import { testProcess } from '../../scripts/acceptance.ts'

test(
  '中途停止验收可回收本次服务、网络、工作区和临时目录，保留同时运行的另一实例',
  { timeout: 180000 },
  async (t) => {
    const sibling = new Lab(t)
    const held = await sibling.service('redis', { mem: 160 })
    const stage = testProcess(['--test', '--test-reporter=tap', 'tests/stack/fixtures/acceptance.ts'], {
      ...process.env,
      NODE_TEST_CONTEXT: undefined,
    })
    let output = ''
    stage.child.stdout.setEncoding('utf8')
    stage.child.stdout.on('data', (s: string) => {
      output += s
    })
    const label = 'label=io.mira.acceptance=' + stage.id
    const containers = () => docker('ps', '-aq', '--filter', label)
    const networks = () => docker('network', 'ls', '-q', '--filter', label)
    const workers = async () =>
      (await docker('ps', '-aq', '--no-trunc', '--filter', 'label=mira-lease'))
        .split('\n')
        .filter(Boolean)
        .map((id) => digest(id).slice(0, 16))
    let worker = ''
    try {
      worker = await Promise.race([
        until(
          '创建临时服务和工作区',
          async () => output.match(/MIRA-STOP-READY ([a-f0-9]{16})/)?.[1],
          110000,
          250,
        ),
        stage.done.then(() => {
          throw Error('测试进程提前结束 ' + output.slice(-400))
        }),
      ])
      assert.ok(await containers())
      assert.ok(await networks())
      assert.ok((await workers()).includes(worker))
    } finally {
      stage.halt()
      assert.equal(await stage.done, 130)
    }
    assert.equal(await containers(), '')
    assert.equal(await networks(), '')
    assert.ok(!(await workers()).includes(worker))
    assert.ok(!existsSync(stage.dir))
    assert.equal(await docker('inspect', '--format', '{{.State.Running}}', held.id), 'true')
  },
)
