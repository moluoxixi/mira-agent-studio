import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { uid } from '../../apps/api/src/domain/core.ts'
import { setTimeout as wait } from 'node:timers/promises'
import { makeRunner } from '@mira/runner/controller'
import type { Run } from '@mira/domain/types'
import { standardEnvironment } from '@mira/domain/execution'
for (const mode of ['docker', 'opensandbox'])
  test(
    'ARCH-11/12 · ' + mode + ' 预热两个空白容器，示例引擎验证提议和二次反馈，用后销毁，排空无遗留',
    async (t) => {
      const root = mkdtempSync(join(tmpdir(), 'mira-warm-'))
      // Exercise actual containers deterministically, independent of host page-cache pressure.
      const pool = makeRunner(root, mode, undefined, { min: 2, max: 2, capacity: () => true })!
      t.after(async () => {
        await pool.shutdown()
        rmSync(root, { recursive: true, force: true })
      })
      for (let i = 0; i < 120 && pool.info().warm?.idle !== 2; i++) await wait(250)
      assert.equal(pool.info().warm?.idle, 2)
      const ids = new Set<string>()
      for (let i = 0; i < 2; i++) {
        const run = { id: uid() } as Run
        const signal = AbortSignal.timeout(30000)
        let calls = 0
        const lease = await pool.start(
          run,
          signal,
          async (g) => {
            assert.equal(g.text, '核对第 ' + i + ' 份文稿')
            return { text: ++calls === 1 ? '{"action":"call","name":"读取"}' : '结果 ' + i, tokens: 1 }
          },
          undefined,
          undefined,
          { ...standardEnvironment, engine: 'example' },
        )
        try {
          const record = run.isolation!
          assert.equal(record.protocol, 1)
          assert.equal(record.prewarmed, true)
          assert.ok(record.policyChecked && record.worker)
          ids.add(record.worker)
          const answer = await lease.generate(
            {
              model: { id: 'check', name: 'check', ready: true, provider: 'local', context: 4096 },
              signal,
              text: '核对第 ' + i + ' 份文稿',
              system: '仅联调',
              history: [],
              emit: () => {},
            },
            {
              rounds: 2,
              next: async (action) => {
                assert.deepEqual(action, { action: 'call', name: '读取' })
                return '已核对'
              },
            },
          )
          assert.deepEqual(answer, { text: '结果 ' + i, tokens: 2 })
          assert.equal(record.harnessCompleted, true)
        } finally {
          assert.ok(await lease.close())
        }
      }
      assert.equal(ids.size, 2)
      assert.equal(pool.info().warm?.hits, 2)
      await pool.shutdown()
      assert.equal(pool.info().warm?.idle, 0)
      assert.equal(pool.info().cleanup, 0)
      assert.equal(pool.info().active, 0)
      await assert.rejects(pool.probe('example'))
      t.diagnostic(
        'MIRA-EVIDENCE ' +
          JSON.stringify({
            test: 'prewarm-' + mode,
            engine: 'example',
            distinct: ids.size,
            active: 0,
            idle: 0,
            cleanup: 0,
          }),
      )
    },
  )
