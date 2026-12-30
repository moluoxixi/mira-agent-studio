import assert from 'node:assert/strict'
import test from 'node:test'
import { useOperation } from '../../../src/composables/useOperation.ts'
import * as platform from '../../../src/utils/request/platform.ts'
import * as logout from '../../../src/modules/settings/access/logout.ts'
import { deferred, visit } from '../../helpers/studio.ts'

const account = { tenant: 'north', actor: 'reader', space: 'sales', identityEpoch: 1, node: false }

test('EA13 | 会话未登录时复用当前来源提示，错版重新核对并等待确认', async (t) => {
  const { browser, imports, read, mount } = visit(t, 'home')
  Object.assign(browser, { clearInterval() {} })
  imports['utils/request/platform'] = platform
  imports['composables/useOperation'] = { useOperation }
  imports['modules/settings/access/logout'] = logout
  const access = read('modules/settings/access/client.ts')
  imports['modules/settings/access/client'] = access
  imports['modules/settings/access/public'] = access
  imports['router/routes'] = { platformRoutes: () => ({ resolve() {}, navigation: () => [] }) }
  const calls: unknown[] = []
  let hint = 'false'
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push([url, body])
    if (url === '/api/v1/session')
      return Response.json(
        { code: 'UNAUTHENTICATED' },
        { status: 401, headers: { 'X-Mira-Requires-Tenant': hint } },
      )
    if (body.discover) return Response.json({ requiresTenant: true })
    return Response.json({ code: 'LOGIN_SCOPE_CHANGED' }, { status: 409 })
  })
  for (hint of ['false', 'true', 'invalid']) {
    calls.length = 0
    const shell = await mount('layouts/Workbench/Platform', { routes: [] })
    const page = await mount('modules/settings/access/components/EnterpriseLogin/index', {
      initialScope: shell.loginHint.value,
    })
    const expected: unknown[] = [['/api/v1/session', {}]]
    if (hint === 'invalid') expected.push(['/api/oidc', { discover: true }])
    assert.deepEqual(calls, expected)
    assert.equal(page.requiresTenant.value, hint !== 'false')
    if (hint === 'true') await page.signIn()
    if (hint === 'false') {
      await page.signIn()
      expected.push(
        ['/api/oidc', { requiresTenant: false, returnTo: 'home' }],
        ['/api/oidc', { discover: true }],
      )
      assert.equal(page.requiresTenant.value, true)
      assert.match(page.error.value, /重新确认/)
    }
    assert.deepEqual(calls, expected)
    page.unmount()
    shell.unmount()
  }
})

test('EA13 | 仅多企业显示标识，未能核实接入范围时禁止继续', async (t) => {
  const { imports, read, mount } = visit(t, 'home')
  let value: unknown = 'false'
  const calls: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    calls.push(JSON.parse(String(init.body)))
    return Response.json({ requiresTenant: value })
  })
  imports['utils/request/platform'] = platform
  imports['composables/useOperation'] = { useOperation }
  imports['modules/settings/access/logout'] = logout
  imports['modules/settings/access/client'] = read('modules/settings/access/client.ts')
  const page = await mount('modules/settings/access/components/EnterpriseLogin/index')
  assert.equal(page.requiresTenant.value, undefined)
  assert.match(page.error.value, /登录|企业|响应/)
  await page.signIn()
  assert.equal(calls.length, 1)
  for (value of [true, false]) {
    await page.discover()
    assert.equal(page.requiresTenant.value, value)
    if (value) await page.signIn()
  }
  assert.deepEqual(
    calls,
    Array.from({ length: 3 }, () => ({ discover: true })),
  )
})

test('EA13 | 取消切换保留草稿，确认立即停旧请求，按原账号发起目标企业登录', async (t) => {
  const { browser, imports, mount, read, studio } = visit(t, 'agents/edit/one')
  const auth = deferred<Response>(),
    late = deferred<Response>()
  const target = 'https://login.example.test/authorize'
  const redirects: string[] = []
  const changes: object[] = []
  const permissions = ['jobs.read', 'tenant.switch.south']
  t.after(() => platform.clearPrincipal())
  let previous: AbortSignal | null = null
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/v1/session') return Response.json({ ...account, permissions })
    if (path === '/api/v1/jobs/list') {
      previous = init.signal!
      return late.promise
    }
    assert.equal(path, '/api/oidc')
    assert.equal(new Headers(init.headers).get('X-Mira-Tenant'), account.tenant)
    changes.push(JSON.parse(String(init.body)))
    return auth.promise
  })
  Object.assign(browser, { clearInterval() {}, location: { assign: (href: string) => redirects.push(href) } })
  let approve = false
  Object.assign(studio, { leave: () => approve, go() {} })
  imports['utils/request/platform'] = platform
  imports['modules/settings/access/logout'] = logout
  imports['modules/settings/access/public'] = read('modules/settings/access/client.ts')
  imports['router/routes'] = { platformRoutes: () => ({ resolve() {}, navigation: () => [] }) }
  const page = await mount('layouts/Workbench/Platform', { routes: [] })
  assert.deepEqual(page.companies.value, ['south'])
  studio.ui.dirty = true
  const earlier = platform.post('/api/v1/jobs/list')
  await page.changeCompany('south')
  assert.ok(studio.ui.dirty)
  assert.equal(platform.principal.value?.tenant, 'north')
  assert.ok(!(previous as AbortSignal | null)?.aborted)
  approve = true
  await page.changeCompany('elsewhere')
  assert.deepEqual(changes, [])
  const entering = page.changeCompany('south')
  assert.equal(platform.principal.value, null)
  assert.ok((previous as AbortSignal | null)?.aborted)
  assert.equal(studio.ui.dirty, false)
  assert.deepEqual(changes, [{ tenant: 'south', returnTo: 'home', switch: true }])
  late.resolve(Response.json({ text: '旧范围' }))
  await assert.rejects(earlier, { code: 'STALE_SCOPE' })
  auth.resolve(Response.json({ url: target }))
  await entering
  assert.deepEqual(redirects, [target])
  assert.deepEqual(page.companies.value, [])
})

test('T75 | 菜单改选成功后忽略旧空间的迟到提示，仍展示当前选择的拒绝原因', async (t) => {
  const { browser, imports, mount, studio } = visit(t, 'home')
  Object.assign(browser, { clearInterval() {} })
  Object.assign(studio, { leave: () => true })
  t.after(platform.clearPrincipal)
  const slow = deferred<Response>()
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const target = new Headers(init.headers).get('X-Mira-Space')
    if (target === 'store') return slow.promise
    if (target === 'other') return Response.json({ code: 'FORBIDDEN' }, { status: 403 })
    return Response.json({ ...account, space: target === '@personal' ? null : 'sales', permissions: [] })
  })
  imports['utils/request/platform'] = platform
  imports['modules/settings/access/public'] = { enterpriseChoices: () => [], spaceOptions: async () => [] }
  imports['router/routes'] = { platformRoutes: () => ({ resolve() {}, navigation: () => [] }) }
  const page = await mount('layouts/Workbench/Platform', { routes: [] })
  const select = page.selectSpace
  const older = select('store')
  await select('')
  slow.resolve(Response.json({ code: 'FORBIDDEN' }, { status: 403 }))
  await older
  assert.equal(platform.principal.value?.space, null)
  assert.equal(page.notice.value, '')
  await select('other')
  assert.match(page.notice.value, /没有操作权限/)
  assert.equal(platform.principal.value?.space, null)
})

test('窄屏导航在首尾循环，关闭先解除主区隔离，切回桌面不遗留遮罩', async (t) => {
  const { browser, imports, mount } = visit(t, 'home')
  Object.assign(browser, { clearInterval() {} })
  imports['utils/request/platform'] = { ...platform, refreshPrincipal: async () => {} }
  imports['modules/settings/access/public'] = { enterpriseChoices: () => [] }
  imports['router/routes'] = { platformRoutes: () => ({ resolve() {}, navigation: () => [] }) }
  const page = await mount('layouts/Workbench/Platform', { routes: [] })
  const focus: string[] = []
  let width = 40
  page.search.value = { focus: () => focus.push('search') }
  page.menuTrigger.value = {
    element: {
      focus: () => focus.push(page.drawer.value ? 'inert' : 'trigger'),
      getBoundingClientRect: () => ({ width }),
    },
  }
  await page.openMenu()
  await page.closeMenu()
  assert.deepEqual(focus, ['search', 'trigger'])
  page.brand.value = { element: { focus: () => focus.push('first') } }
  const last = { focus: () => focus.push('last') }
  page.account.value = { open: false, querySelector: () => last }
  await page.openMenu()
  const preventDefault = () => focus.push('cycle')
  page.cycleMenu({ target: last, preventDefault })
  page.cycleMenu({ target: page.brand.value.element, shiftKey: true, preventDefault })
  assert.deepEqual(focus.slice(3), ['cycle', 'first', 'cycle', 'last'])
  browser.dispatchEvent(new Event('resize'))
  assert.equal(page.drawer.value, true)
  width = 0
  browser.dispatchEvent(new Event('resize'))
  assert.equal(page.drawer.value, false)
})

test('刷新指定业务空间和个人空间时重新核权，失权后页面不自动回落到默认空间的同名资源', async (t) => {
  const { browser, imports, mount, studio } = visit(t, 'agents/edit/a/d')
  const scopes: (string | null)[] = []
  let space: string | null | undefined = 'store'
  let denied = false
  Object.assign(browser, { clearInterval() {} })
  Object.assign(studio, {
    requestedSpace: () => space,
    resetNavigation: (next?: string | null) => {
      space = next
      studio.current.value = 'home'
    },
  })
  t.after(platform.clearPrincipal)
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/v1/session')
    const requested = new Headers(init.headers).get('X-Mira-Space')
    scopes.push(requested)
    if (denied) return Response.json({ code: 'FORBIDDEN' }, { status: 403 })
    return Response.json({
      ...account,
      space: requested === '@personal' ? null : (requested ?? 'sales'),
      permissions: ['agents.save', 'agents.draft'],
    })
  })
  imports['utils/request/platform'] = platform
  imports['modules/settings/access/public'] = { enterpriseChoices: () => [], spaceOptions: async () => [] }
  imports['router/routes'] = {
    platformRoutes: () => ({ resolve: () => ({ key: 'agents' }), navigation: () => [] }),
  }
  const view = await mount('layouts/Workbench/Platform', { routes: [] })
  assert.equal(platform.principal.value?.space, 'store')
  assert.equal(studio.current.value, 'agents/edit/a/d')
  view.unmount()
  platform.clearPrincipal()
  space = null
  const personal = await mount('layouts/Workbench/Platform', { routes: [] })
  assert.equal(platform.principal.value?.space, null)
  personal.unmount()
  platform.clearPrincipal()
  space = 'store'
  denied = true
  const blocked = await mount('layouts/Workbench/Platform', { routes: [] })
  assert.match(blocked.problem.value, /没有操作权限/)
  assert.equal(platform.principal.value, null)
  assert.equal(studio.current.value, 'home')
  assert.deepEqual(scopes, ['store', '@personal', 'store'])
  denied = false
  await blocked.sync(true)
  assert.equal(blocked.problem.value, '')
  assert.equal(scopes.at(-1), null)
  assert.equal(studio.current.value, 'home')
})
