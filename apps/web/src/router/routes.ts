import type { Component } from 'vue'
import type { Agent, State } from '@mira/domain/types'

export type RouteContext = {
  state: State
  path: string
  active?: Agent
  edit: boolean
  admin: boolean
}
type Check = (context: RouteContext) => boolean
const sections = ['工作空间', '资源', '管理'] as const
type Section = (typeof sections)[number]
export type Route = {
  key: string
  authorized?: boolean
  load: () => Promise<{ default: Component }>
  allow?: Check
  fullscreen?: boolean
  activeMenu?: string
  title?: string
  menu?: {
    section: Section | ((context: RouteContext) => Section)
    order: number
    label: string | ((context: RouteContext) => string)
    icon: Component
    visible?: Check
  }
}

export function createRoutes(routes: Route[]) {
  const regular = new Map<string, Route>()
  const authorized = new Map<string, Route>()
  for (const route of routes) {
    const table = route.authorized ? authorized : regular
    if (table.has(route.key)) throw Error('同一身份模式重复注册页面 ' + route.key)
    table.set(route.key, route)
  }
  const tableFor = ({ state }: RouteContext) => (state.authorization ? authorized : regular)
  const allowed = (route: Route, ctx: RouteContext) => !route.allow || route.allow(ctx)
  function resolve(ctx: RouteContext) {
    const route = tableFor(ctx).get(ctx.path.split('/')[0])
    return route && allowed(route, ctx) ? route : undefined
  }
  function navigation(ctx: RouteContext): Navigation {
    const items = [...tableFor(ctx).values()]
      .flatMap((route) => {
        const menu = route.menu
        if (!menu || !allowed(route, ctx) || (menu.visible && !menu.visible(ctx))) return []
        return [
          {
            icon: menu.icon,
            order: menu.order,
            section: typeof menu.section === 'string' ? menu.section : menu.section(ctx),
            key: route.key,
            label: typeof menu.label === 'string' ? menu.label : menu.label(ctx),
          },
        ]
      })
      .sort((a, b) => a.order - b.order)
    return sections
      .map((title) => ({ title, items: items.filter((item) => item.section === title) }))
      .filter((group) => group.items.length)
  }
  return { resolve, navigation }
}

export type Navigation = { title: Section; items: { key: string; label: string; icon: Component }[] }[]

const platformGroups = [
  '工作台',
  '资源',
  '企业接入',
  '空间与资源权限',
  'MCP 网关管理',
  '资源配置',
  '平台治理',
  '运营分析',
  '个人',
] as const
export type PlatformRoute = {
  key: string
  group: (typeof platformGroups)[number]
  label: string
  order: number
  any: string[]
  requiresSpace?: boolean
  hidden?: boolean
  icon: Component
  load: Route['load']
}

type Allowed = (permission: string) => boolean

export function platformRoutes(items: PlatformRoute[]) {
  const routes = new Map<string, PlatformRoute>()
  for (const route of items) {
    if (routes.has(route.key) || ['team', 'gateway', 'platform'].includes(route.key))
      throw Error('无效页面 ' + route.key)
    routes.set(route.key, route)
  }
  const allowed = (route: PlatformRoute, can: Allowed, space: string | null) =>
    (!route.requiresSpace || !!space) && (route.any.length ? route.any.some(can) : route.key === 'home')
  function resolve(path: string, can: Allowed, space: string | null) {
    if (!/^[\w-]{1,96}(?:\/[\w-]{1,96}){0,3}$/.test(path)) return
    const [key, id] = path.split('/')
    if (id && ['changes', 'reviews', 'runs', 'logs', 'audit', 'my-usage', 'usage'].includes(key)) return
    if (id && key === 'quota' && (path.split('/').length !== 2 || !can('budget.requests'))) return
    const route = routes.get(key === 'changes' ? 'audit' : key)
    return route && allowed(route, can, space) ? route : undefined
  }
  function navigation(can: Allowed, space: string | null) {
    const available = items
      .filter((route) => !route.hidden && allowed(route, can, space))
      .sort((a, b) => a.order - b.order)
    return platformGroups
      .map((title) => ({ title, items: available.filter((route) => route.group === title) }))
      .filter((group) => group.items.length)
  }
  return { resolve, navigation }
}
