import assert from 'node:assert/strict'
import { globSync } from 'node:fs'
import test from 'node:test'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { visit } from '../../helpers/studio.ts'
import { compileView } from '../../helpers/vue.ts'
import { platformRoutes, type PlatformRoute } from '../../../src/router/routes.ts'
import * as platform from '../../../src/utils/request/platform.ts'

const modules = new URL('../../../src/modules/', import.meta.url)
const routes: PlatformRoute[] = []
for (const file of globSync('*/*/route.ts', { cwd: modules })) {
  const entries = await import(new URL(file, modules).href)
  assert.deepEqual(Object.keys(entries), ['platform'], file)
  routes.push(...entries.platform)
}
const { resolve, navigation } = platformRoutes(routes)
const all = () => true

test('只注册正式工作台的菜单和深链，空分组不展示', () => {
  assert.deepEqual(
    navigation(all, 'A').map((group) => group.items.map((item) => item.key).join(' ')),
    [
      'home agents chat tasks staff business',
      'souls skills mcp knowledge environment-library catalog authoring a2a',
      'integration',
      'spaces',
      'gateway-policy',
      'models connections environments quota',
      'reviews governance audit recovery logs',
      'runs quality verification usage',
      'notices my-usage',
    ],
  )
  assert.deepEqual(
    navigation(() => false, null).flatMap((g) => g.items.map((i) => i.key)),
    ['home'],
  )
  const keys = (query: string) => navigation(all, 'A', query).flatMap((g) => g.items.map((i) => i.key))
  assert.deepEqual(keys(' 技能 '), ['skills'])
  assert.deepEqual(keys('助手'), ['agents', 'a2a'])
  assert.deepEqual(keys('aGeNt'), ['agents'])
  assert.deepEqual(
    navigation(() => false, 'A', '助手'),
    [],
  )
  assert.deepEqual(navigation(all, null, '技能'), [])
  assert.throws(() => platformRoutes([...routes, routes[0]]), /无效页面/)
  for (const key of ['team', 'changes', 'gateway', 'platform'])
    assert.throws(() => platformRoutes([{ ...routes[0], key }]), /无效页面/)
})

test('手输或刷新地址只受理已登记的确切目标，旧入口和多余后缀不触发页面加载', () => {
  for (const path of [
    'audit',
    'reviews',
    'agents/new',
    'agents/drafts',
    'agents/versions',
    'agents/edit/a/d',
    'agents/grants/a/1',
    'chat/job/j',
    'chat/a/b',
    'chat/a/b/c',
    'tasks/j',
    'staff/s/c',
    'business/staff/c',
    'governance/g',
    'job-trace/j',
    'quota/q',
    'skills/k',
    'souls/s',
    'authoring/site/2',
    'catalog/skill/k/3',
    'catalog/health',
    'connections/a2a',
    'environments/E3/1',
  ])
    assert.equal(resolve(path, all, 'A')?.key, path.split('/')[0], path)
  for (const path of [
    'changes',
    'changes/private',
    'gateway',
    'gateway/lab',
    'team',
    'team/A',
    'directory',
    'platform',
    'edit/new/A',
    'connections/B',
    'connections/a2a/all',
    'environments/E5/1',
    'environments/E3/0',
    'environments/E3/99999999999999999999',
    'catalog/health/other',
    'use/a/A',
    'home/team',
    'reviews/1',
    'audit/changes',
    'agents/edit',
    'agents/edit/a',
    'agents/new/A',
    'agents/other',
    'agents/grants/a/zero',
    'agents/grants/a/0',
    'agents/versions/1',
    'chat/a',
    'chat/job/j/extra',
    'tasks/j/extra',
    'business/staff',
    'quota/q/w',
    'authoring/site/0',
    'catalog/skill/k',
    'catalog/other/k/1',
    'skills//x',
    'skills/..',
    'skills/%2f',
    'skills/' + 'x'.repeat(97),
  ])
    assert.equal(resolve(path, all, 'A'), undefined, path)
})

test('授权只对具体操作生效，根页面可见不代表可读深链', () => {
  for (const [path, permission] of [
    ['agents/edit/a/d', 'agents.save'],
    ['agents/drafts', 'agents.available'],
    ['agents/grants/a/1', 'grants.list'],
    ['chat/job/j', 'jobs.submit'],
    ['tasks/j', 'jobs.list'],
    ['governance/c', 'governance.list'],
    ['catalog/soul/s/1', 'catalog.list'],
    ['quota/q', 'budget.quota'],
    ['catalog/health', 'catalog.list'],
    ['connections/a2a', 'connections.list'],
    ['environments/E3/1', 'runtime.bind'],
  ]) {
    const can = (value: string) => value === permission
    assert.ok(resolve(path.split('/')[0], can, 'A'), path)
    assert.equal(resolve(path, can, 'A'), undefined, path)
  }
  for (const path of [
    'agents/new',
    'agents/edit/a/d',
    'agents/drafts',
    'agents/versions',
    'catalog/skill/s/1',
    'connections/a2a',
    'catalog/health',
    'environments/E3/1',
  ])
    assert.equal(resolve(path, all, null), undefined, path)
})

test('装配失败保留恢复动作，只重试当前配置接口', async (t) => {
  const calls: string[] = []
  const replies = [
    () => new Response('内部配置', { status: 404 }),
    () => Response.json({ backend: 'legacy', schemaVersion: 'DB03' }),
    () => {
      throw new DOMException('内部配置', 'TimeoutError')
    },
    () => new Response('内部配置', { status: 403 }),
    () => Response.json({ backend: 'hono', schemaVersion: 'DB03' }),
  ]
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url)
    return replies.shift()!()
  })
  const { imports, mount } = visit(t, 'reviews')
  imports['utils/request/platform'] = platform
  const page = await mount('App', { routes })
  for (const expected of [/尚未配置/, /无法识别/, /超时/, /没有操作权限/]) {
    assert.equal(page.ready.value, false)
    assert.match(page.problem.value, expected)
    assert.doesNotMatch(page.problem.value, /内部配置/)
    await page.boot()
  }
  assert.equal(page.ready.value, true)
  assert.equal(page.problem.value, '')
  assert.deepEqual(calls, Array(5).fill('/api/v1/profile'))
})

test('取消离开时还原草稿地址，切换后浏览器后退不在新空间打开同名内容', async (t) => {
  let accept = false
  const address = { hash: '#agents/edit/a/d' }
  const history = {
    state: null as null | { scope: string },
    replaceState(value: { scope: string }, _: string, target?: string) {
      this.state = value
      if (target) address.hash = target
    },
    pushState(value: { scope: string }, _: string, target: string) {
      this.replaceState(value, '', target)
    },
  }
  const browser = Object.assign(new EventTarget(), { confirm: () => accept, history })
  for (const [key, value] of Object.entries({ location: address, window: browser })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const { ui } = await import('../../../src/composables/useUi.ts')
  const { current, go, listenForNavigation, requestedSpace, resetNavigation } =
    await import('../../../src/router/navigation.ts')
  const stop = listenForNavigation()
  const previous = history.state
  ui.dirty = true
  go('home')
  assert.equal(current.value, 'agents/edit/a/d')
  browser.dispatchEvent(new Event('hashchange'))
  address.hash = '#tasks/j'
  browser.dispatchEvent(new Event('hashchange'))
  assert.equal(address.hash, '#agents/edit/a/d')
  assert.equal(ui.dirty, true)
  assert.equal(browser.dispatchEvent(new Event('beforeunload', { cancelable: true })), false)
  accept = true
  go('tasks/j')
  assert.equal(current.value, 'tasks/j')
  assert.equal(ui.dirty, false)
  resetNavigation('B')
  assert.equal(requestedSpace(), 'B')
  go('tasks/new')
  assert.equal(Reflect.get(history.state!, 'space'), 'B')
  go('home')
  assert.equal(current.value, 'home')
  assert.notDeepEqual(history.state, previous)
  history.state = previous
  address.hash = '#agents/edit/a/d'
  for (const event of ['popstate', 'hashchange']) browser.dispatchEvent(new Event(event))
  assert.equal(current.value, 'unavailable')
  assert.equal(address.hash, '#unavailable')
  assert.equal(Reflect.get(history.state!, 'space'), 'B')
  assert.equal(resolve(current.value, all, 'B'), undefined)
  stop()
  address.hash = '#home'
  browser.dispatchEvent(new Event('hashchange'))
  assert.equal(current.value, 'unavailable')
})

test('正式工作台的全部页面与组件模板均可编译', () => {
  const files = globSync('**/*.vue', { cwd: new URL('../../../src/', import.meta.url) })
  assert.ok(files.includes('App.vue'))
  for (const file of files) compileView(file)
})

test('页面加载失败时保留未保存的草稿，提供手动刷新提示', async (t) => {
  const { studio, read, imports } = visit(t, 'agents/new')
  studio.ui.dirty = true
  const placeholder = 'components/ViewState/index.vue'
  imports[placeholder] = read(placeholder, true)
  const { lazyView } = read('router/lazyView.ts')
  const failure = Error('页面资源离线')
  const app = createSSRApp(lazyView(() => Promise.reject(failure)))
  imports['naive-ui'] = await import('naive-ui')
  imports['components/ControlHint/index.vue'] = read('components/ControlHint/index.vue', true)
  app.component('Btn', read('components/BaseButton/index.vue', true).default)
  const errors: unknown[] = []
  app.config.errorHandler = (error) => errors.push(error)
  const html = await renderToString(app)
  assert.deepEqual(errors, [failure])
  assert.match(html, /role="alert"/)
  assert.match(html, /先保留草稿/)
  assert.match(html, /刷新页面/)
  assert.match(html, /<button[^>]*type="button"/)
  assert.equal(studio.ui.dirty, true)
})
