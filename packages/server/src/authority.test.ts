import assert from 'node:assert/strict'
import test from 'node:test'
import { baseUrl } from './authority.ts'

test('服务源只接受规范地址，回环可以用 HTTP，业务路径、查询参数和凭据不得混入', () => {
  for (const origin of ['http://127.0.0.1:4310', 'https://example.org'])
    assert.equal(baseUrl.parse(origin), origin)
  for (const origin of [
    'http://example.org',
    'https://example.org/api',
    'https://example.org?a',
    'https://user@example.org',
  ])
    assert.ok(!baseUrl.safeParse(origin).success)
})
