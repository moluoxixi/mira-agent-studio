import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope } from 'vue'
import { usePublishedSite } from './usePublishedSite.ts'
import type { Frame } from '../manifest.ts'

const live: Frame = {
  siteId: 'weekly',
  title: '本周库存',
  sku: 'milk',
  version: 2,
  liveVersion: 2,
  state: 'published',
  html: '<p>批准的页面</p>',
}

test('T16 · 已打开网页被撤回或内容失配时，前台自动清除 iframe 和库存，不再次查询企业数据', async (t) => {
  for (const reason of ['withdrawal', 'mismatch']) {
    let tick!: () => Promise<void>
    const alarm = t.mock.method(globalThis, 'setInterval', (run: () => Promise<void>) => {
      tick = run
      return undefined
    })
    const scope = effectScope()
    let calls = 0
    const view = scope.run(() =>
      usePublishedSite(async (id, version) => {
        calls++
        assert.equal(id, live.siteId)
        assert.equal(version, live.version)
        if (calls === 1) return live
        if (reason === 'withdrawal') throw Error('该版本已撤回')
        return { ...live, html: '<p>未经核对的新内容</p>' }
      }),
    )!
    view.frame.value = live
    view.published.value = true
    view.stock.value = { sku: 'milk', quantity: 120 }
    await tick()
    assert.equal(view.stock.value?.quantity, 120)
    assert.equal(view.frame.value?.html, live.html)
    await tick()
    assert.equal(view.frame.value, undefined)
    assert.equal(view.stock.value, undefined)
    assert.equal(view.published.value, false)
    assert.equal(calls, 2)
    scope.stop()
    alarm.mock.restore()
  }
})

test('T16 · 旧版本回验迟到不能关闭新版本或还原旧数据，私有预览不轮询线上地址', async () => {
  const scope = effectScope()
  let release!: () => void
  let calls = 0
  const view = scope.run(() =>
    usePublishedSite(async () => {
      calls++
      await new Promise<void>((resolve) => {
        release = resolve
      })
      throw Error('旧版本已撤回')
    }),
  )!
  try {
    view.frame.value = live
    await view.recheck()
    assert.equal(calls, 0)
    view.published.value = true
    const pending = view.recheck()
    await view.recheck()
    assert.equal(calls, 1)
    view.clearFrame()
    view.frame.value = { ...live, version: 3, liveVersion: 3 }
    view.published.value = true
    release()
    await pending
    assert.equal(view.frame.value?.version, 3)
    assert.equal(view.published.value, true)
    assert.equal(view.stock.value, undefined)
  } finally {
    scope.stop()
  }
})
