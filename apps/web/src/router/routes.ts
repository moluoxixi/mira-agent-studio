import type { Component } from 'vue'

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
  keywords?: string
  order: number
  any: string[]
  requiresSpace?: boolean
  hidden?: boolean
  detail?: (parts: string[], can: Allowed, space: string | null) => boolean
  icon: Component
  load: () => Promise<{ default: Component }>
}

type Allowed = (permission: string) => boolean

export function platformRoutes(items: PlatformRoute[]) {
  const routes = new Map<string, PlatformRoute>()
  for (const route of items) {
    if (routes.has(route.key) || ['team', 'gateway', 'platform', 'changes'].includes(route.key))
      throw Error('无效页面 ' + route.key)
    routes.set(route.key, route)
  }
  const allowed = (route: PlatformRoute, can: Allowed, space: string | null) =>
    (!route.requiresSpace || !!space) && (route.any.length ? route.any.some(can) : route.key === 'home')
  function resolve(path: string, can: Allowed, space: string | null) {
    if (!/^[\w-]{1,96}(?:\/[\w-]{1,96}){0,3}$/.test(path)) return
    const [key, ...parts] = path.split('/')
    const route = routes.get(key)
    if (parts.length && !route?.detail?.(parts, can, space)) return
    return route && allowed(route, can, space) ? route : undefined
  }
  function navigation(can: Allowed, space: string | null, query = '') {
    const term = query.trim().toLowerCase()
    const available = items
      .filter(
        (route) =>
          !route.hidden &&
          allowed(route, can, space) &&
          (route.group + route.label + ' ' + (route.keywords ?? '')).toLowerCase().includes(term),
      )
      .sort((a, b) => a.order - b.order)
    return platformGroups
      .map((title) => ({ title, items: available.filter((route) => route.group === title) }))
      .filter((group) => group.items.length)
  }
  return { resolve, navigation }
}
