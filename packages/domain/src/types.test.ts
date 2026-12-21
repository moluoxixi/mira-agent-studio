import test from 'node:test'
import assert from 'node:assert/strict'

test('执行配置保存后忽略对象字段顺序，保留流程与环境的真实变化', async () => {
  const { same, configDiff, emptyConfig } = await import('./types.ts')
  const config = {
    ...emptyConfig('local'),
    name: '采购测试',
    execution: 'flow' as const,
    environment: 'office',
    links: [
      { id: 'f1', v: 1, brief: '法务' },
      { id: 'f2', v: 1, brief: '行政' },
    ],
  }
  const saved = {
    environment: 'office',
    execution: 'flow',
    ...emptyConfig('local'),
    name: config.name,
    links: config.links,
  }
  assert.equal(same(config, saved), true)
  assert.equal(same(config, { ...config, links: config.links.toReversed() }), false)
  assert.deepEqual(
    configDiff(config, { ...config, execution: 'auto', environment: 'review', approve: true }),
    ['执行模式', '运行环境', '运行前审批'],
  )
})
