import assert from 'node:assert/strict'
import test from 'node:test'
import { platformRoutes, type PlatformRoute } from './routes.ts'
const route = (key: string, group: PlatformRoute['group']): PlatformRoute => ({
  key,
  group,
  label: key,
  any: [key + '.read'],
  order: 1,
  icon: {},
  load: async () => ({ default: {} }),
})
const routes = platformRoutes([
  route('home', '工作台'),
  route('audit', '平台治理'),
  route('gateway-policy', 'MCP 网关管理'),
  { ...route('reviews', '平台治理'), requiresSpace: true },
])

test('空管理分组不展示，旧地址不能借新权限访问已退役的团队或联测入口', () => {
  const can = (permission: string) => permission === 'audit.read'
  assert.deepEqual(
    routes.navigation(can, 'a').map((item) => item.title),
    ['平台治理'],
  )
  assert.equal(routes.resolve('audit', can, 'a')?.key, 'audit')
  assert.equal(routes.resolve('changes', can, 'a'), undefined)
  assert.equal(routes.resolve('changes/private', can, 'a'), undefined)
  assert.equal(
    routes.resolve('gateway', () => true, 'a'),
    undefined,
  )
  assert.equal(
    routes.resolve('team', () => true, 'a'),
    undefined,
  )
  assert.equal(
    routes.resolve('reviews', () => true, null),
    undefined,
  )
  assert.equal(routes.resolve('reviews', () => true, 'a')?.key, 'reviews')
  assert.equal(routes.resolve('reviews', can, 'a'), undefined)
})
