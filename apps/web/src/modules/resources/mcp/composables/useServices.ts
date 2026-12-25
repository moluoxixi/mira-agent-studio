import { computed, ref } from 'vue'
import { liveOf } from '@mira/domain/types'
import { isLibrary } from '@mira/domain/knowledge'
import type { Capability, Service } from '@mira/contracts/mcp'
import { state, team } from '../../../../composables/useSession'
import { bindingCounts, useResourceFilter } from '../../../../composables/useResources'

export function serviceName(s: Service) {
  if (!s.managedApi) return s.name
  return state.value.sources?.find((entry) => entry.id === s.source && entry.operation)?.name || s.name
}
export const sourceType = (s: Service) =>
  s.managedApi ? '接口生成' : s.document ? '只读资源' : s.type === 'sample' ? '本地示例' : 'MCP 服务'
export const toolStatus = (s: Service, c: Capability) =>
  !s.enabled ? '服务停用' : s.allowed.includes(c.id) ? '已授权' : '待授权'
export function uses(s: Service, c: Capability) {
  const binds = (cfg?: { services: { id: string; caps: string[] }[] }) =>
    !!cfg?.services.some((b) => b.id === s.id && b.caps.includes(c.id))
  return team.value.agents.flatMap((a) => {
    const live = liveOf(a)
    const active = binds(live?.config),
      draft = binds(a.draft)
    const pilot = !!a.pilot && binds(a.releases.find((r) => r.v === a.pilot?.v)?.config)
    return active || draft || pilot ? [{ id: a.id, name: a.draft.name, active, draft, pilot }] : []
  })
}
export function useServices() {
  const { keyword, section, matches, reset } = useResourceFilter()
  const mode = ref('服务列表')
  const sections = ['全部', '只读', '可能写入', '已授权', '待授权', '服务停用']
  const usage = computed(() => bindingCounts(team.value.agents, 'services'))
  const sources = computed(() => team.value.services.filter((s) => !isLibrary(s)))
  const services = computed(() =>
    sources.value.filter((s) => matches(s.name, serviceName(s), s.description, sourceType(s))),
  )
  const tools = computed(() =>
    sources.value
      .flatMap((s) =>
        s.capabilities
          .filter((c) => c.kind === 'tool')
          .map((c) => {
            const label = s.labels?.[c.id]
            const state = toolStatus(s, c)
            return { s, c, label, state, agents: uses(s, c) }
          }),
      )
      .filter(
        ({ s, c, label, state }) =>
          matches(
            c.name,
            c.desc,
            s.name,
            serviceName(s),
            sourceType(s),
            label?.label || '',
            label?.purpose || '',
          ) && ['全部', state, c.readOnly ? '只读' : '可能写入'].includes(section.value),
      ),
  )
  const drafts = computed(
    () => team.value.toolDrafts?.filter((d) => matches(d.spec.name, d.spec.description, d.spec.path)) || [],
  )
  return { keyword, section, sections, mode, tools, services, drafts, usage, reset }
}
