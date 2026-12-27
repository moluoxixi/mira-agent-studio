import assert from 'node:assert/strict'
import test from 'node:test'
import { computed, effectScope, ref } from 'vue'
import { useExpiration } from './useExpiration.ts'

test('T22/28/34 · 页面不刷新时也逐项关闭到期许可，更换对象或离开后不沿用旧时钟', async (t) => {
  let now = 100
  t.mock.method(Date, 'now', () => now)
  const scope = effectScope()
  t.after(() => scope.stop())
  const items = ref([101, 5000])
  const expired = scope.run(() => {
    const check = useExpiration(() => items.value)
    return computed(() => items.value.map(check))
  })!
  assert.deepEqual(expired.value, [false, false])
  now = 101
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(expired.value, [true, false])
  items.value = [102, 5000, now + 3000000000]
  assert.deepEqual(expired.value, [false, false, false])
  now = 102
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(expired.value, [true, false, false])
  items.value = [NaN, now - 1]
  assert.deepEqual(expired.value, [true, true])
})
