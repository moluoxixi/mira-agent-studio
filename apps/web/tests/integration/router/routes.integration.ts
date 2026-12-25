import assert from 'node:assert/strict'
import { globSync } from 'node:fs'
import test from 'node:test'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { visit } from '../../helpers/studio.ts'
import { emptyConfig, type State } from '@mira/domain/types'
import { createRoutes, type Route, type RouteContext } from '../../../src/router/routes.ts'

const modules = new URL('../../../src/modules/', import.meta.url)
const routes: Route[] = []
for (const file of globSync('*/*/route.ts', { cwd: modules })) {
  const { default: entries } = await import(new URL(file, modules).href)
  routes.push(...entries)
}
const { resolve, navigation } = createRoutes(routes)
const member: State = {
  role: 'member',
  me: { id: 'm', name: '成员', login: 'm', teams: [] },
  team: {
    id: 'A',
    name: 'A',
    agents: [],
    services: [],
    skills: [],
    members: [],
    models: [],
    defaultModel: '',
    budget: 0,
  },
  providers: [],
  sources: [],
  runs: [],
  audits: [],
  today: 0,
}
const visitor: RouteContext = { state: member, path: 'home', admin: false, edit: false }
const owner = {
  ...visitor,
  state: { ...member, role: 'owner', gatewayLab: true },
  admin: true,
  edit: true,
} satisfies RouteContext
function menu(context: RouteContext) {
  return navigation(context).map((group) => group.items.map((item) => item.key).join(' '))
}

test('模块声明保留工作台菜单分组、顺序和不出现在菜单里的深链', () => {
  assert.deepEqual(menu(owner), [
    'home agents staff chat tasks catalog',
    'prompts skills mcp knowledge',
    'reviews quality business gateway runs logs usage environments models team',
  ])
  assert.deepEqual(menu(visitor), [
    'home agents staff chat tasks catalog',
    'quality business runs logs usage team',
  ])
  assert.equal(resolve({ ...visitor, path: 'knowledge' })?.key, 'knowledge')
  assert.equal(
    menu({ ...visitor, state: { ...member, enterprise: { enabled: true, label: '', scope: 'A' } } })[0],
    'home agents staff chat tasks catalog knowledge',
  )
  for (const path of [
    'prompts',
    'skills',
    'mcp',
    'models',
    'environments',
    'reviews',
    'changes',
    'gateway',
    'edit/new/A',
  ]) {
    assert.equal(resolve({ ...visitor, path }), undefined, path)
    assert.ok(resolve({ ...owner, path }), path)
  }
  assert.equal(
    resolve({ ...owner, path: 'gateway', state: { ...owner.state, gatewayLab: false } }),
    undefined,
  )
  assert.equal(resolve({ ...owner, path: 'changes' })?.activeMenu, 'runs')
  assert.equal(resolve({ ...visitor, path: 'directory' })?.activeMenu, 'agents')
  assert.equal(resolve({ ...visitor, path: 'missing' }), undefined)
  assert.throws(() => createRoutes([...routes, routes[0]]), /重复注册/)
})

test('授权模式只使用本模式的实现，常规编辑权限不能替代授权动作', () => {
  const authorization = { tenant: 'T', approve: false, configure: false, admin: false, actions: [] }
  const limited = { ...owner, state: { ...owner.state, authorization } }
  assert.deepEqual(menu(limited), ['home tasks business'])
  for (const path of [
    'agents',
    'environments',
    'reviews',
    'gateway',
    'chat/id/A/session',
    'knowledge',
    'edit/new/A',
    'skills',
  ])
    assert.equal(resolve({ ...limited, path }), undefined, path)
  const granted = {
    ...visitor,
    state: {
      ...member,
      authorization: { tenant: 'T', approve: true, configure: true, admin: true, actions: ['platform.read'] },
    },
  }
  assert.deepEqual(menu(granted), [
    'home chat tasks reviews business knowledge',
    'agents environments gateway',
  ])
  for (const path of [
    'home',
    'chat/id/A/session',
    'tasks',
    'reviews',
    'business',
    'knowledge',
    'agents',
    'environments',
    'gateway',
  ]) {
    assert.equal(resolve({ ...granted, path })?.authorized, true, path)
    assert.ok(resolve({ ...owner, path }) && !resolve({ ...owner, path })?.authorized, path)
  }
})

test('编辑、已发布版本与跨团队连接管理分别核对目标和身份', () => {
  const active = {
    id: 'a',
    owner: 'm',
    draft: emptyConfig(''),
    rev: 1,
    releases: [],
    live: null,
    updated: 1,
    created: 1,
  }
  assert.equal(resolve({ ...owner, path: 'edit/missing/A' }), undefined)
  assert.equal(resolve({ ...owner, path: 'edit/a/A', active })?.fullscreen, true)
  assert.equal(resolve({ ...visitor, path: 'use/a/A', active }), undefined)
  assert.equal(resolve({ ...visitor, path: 'use/a/A', active: { ...active, live: 1 } })?.activeMenu, 'chat')
  const operator = { ...visitor, state: { ...member, me: { ...member.me, operator: true } } }
  assert.equal(resolve({ ...owner, path: 'connections/B' }), undefined)
  assert.equal(resolve({ ...operator, path: 'connections' }), undefined)
  assert.equal(resolve({ ...operator, path: 'connections/B' })?.activeMenu, 'models')
  assert.equal(resolve({ ...operator, path: 'platform' })?.key, 'platform')
})

test('取消放弃草稿时还原原地址，确认后按深链团队重新加载', async (t) => {
  let accept = false
  const browser = Object.assign(new EventTarget(), { confirm: () => accept, scrollTo() {} })
  const address = { hash: '#edit/new/A' }
  for (const [key, value] of Object.entries({ location: address, localStorage: {}, window: browser })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const { data } = await import('../../../src/composables/useSession.ts')
  const { ui } = await import('../../../src/composables/useUi.ts')
  const { current, go, listenForNavigation, routeTeam } = await import('../../../src/router/navigation.ts')
  data.value = member
  const loads: string[] = []
  const stop = listenForNavigation(async () => {
    loads.push(routeTeam.value)
  })
  ui.dirty = true
  go('home')
  assert.equal(current.value, 'edit/new/A')
  address.hash = '#chat/a/B/session'
  browser.dispatchEvent(new Event('hashchange'))
  assert.equal(address.hash, 'edit/new/A')
  assert.equal(ui.dirty, true)
  assert.deepEqual(loads, [])
  accept = true
  address.hash = '#chat/a/B/session'
  browser.dispatchEvent(new Event('hashchange'))
  assert.equal(current.value, 'chat/a/B/session')
  assert.equal(ui.dirty, false)
  assert.deepEqual(loads, ['B'])
  stop()
  address.hash = '#chat/a/C/session'
  browser.dispatchEvent(new Event('hashchange'))
  assert.deepEqual(loads, ['B'])
})

test('页面加载失败时保留未保存的草稿，提供手动刷新提示', async (t) => {
  const { studio, read, imports } = visit(t, 'edit/new/A', {})
  studio.ui.dirty = true
  const placeholder = 'components/ViewState/index.vue'
  imports[placeholder] = read(placeholder, true)
  const { lazyView } = read('router/lazyView.ts')
  const failure = Error('页面资源离线')
  const app = createSSRApp(lazyView(() => Promise.reject(failure)))
  const errors: unknown[] = []
  app.config.errorHandler = (error) => errors.push(error)
  const html = await renderToString(app)
  assert.deepEqual(errors, [failure])
  assert.match(html, /role="alert"/)
  assert.match(html, /先保留草稿/)
  assert.match(html, /刷新页面/)
  assert.equal(studio.ui.dirty, true)
})
