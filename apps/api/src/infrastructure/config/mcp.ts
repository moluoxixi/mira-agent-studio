import type { Source } from '@mira/contracts/mcp'
import type { Endpoint } from '@mira/domain/web'
import { check, fingerprint, text } from '../../domain/core.ts'

const sources: Source[] = [
  {
    id: 'handbook',
    name: '门店交接规范',
    type: 'sample',
    description: '提供一份只读的交接清单，可用于检查交接信息是否完整。',
  },
  {
    id: 'product',
    name: '商品资料查询',
    type: 'sample',
    description: '按编码查询示例商品的名称与陈列分区。',
  },
]
type Remote = {
  target?: string
  name: string
  description: string
  url: string
  tokenEnv?: string
  teams: string[]
}
const remotes = new Map<string, Remote>()
for (const r of JSON.parse(process.env.MIRA_MCP || '[]') as Remote[]) {
  const u = new URL(r.url)
  check(
    u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash && Array.isArray(r.teams),
    '远程 MCP 需要指定团队和不含凭据的 HTTPS 地址',
  )
  check(!(r.target && r.tokenEnv), '个人授权与固定凭据不可混用')
  const id = 'http-' + fingerprint({ name: r.name, url: r.url }).slice(0, 20)
  remotes.set(id, r)
  sources.push({ id, name: text(r.name, 48), description: text(r.description || '', 160, 0), type: 'http' })
}
export const teamSources = (team: string, other: Source[] = []) => [
  ...sources.filter((s) => s.type === 'sample' || remotes.get(s.id)?.teams.includes(team)),
  ...other,
]
export function publicPresets(team: string) {
  return teamSources(team).filter((s) => s.type === 'http' && requiresPublicGrant(s.id))
}
export function requiresPublicGrant(id: string, endpoint?: Endpoint) {
  return !(endpoint || remotes.get(id))?.target
}

export function sampleSources() {
  return sources.filter((s) => s.type === 'sample')
}
export function configuredRemote(id: string) {
  return remotes.get(id)
}
