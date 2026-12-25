<script setup lang="ts">
import { computed, ref } from 'vue'
import type { AgentConfig } from '@mira/contracts/agents'
import { bindingState, choiceIssue, serverCatalog, type McpChoice } from '@mira/domain/mcp-bindings'
import { isLibrary } from '@mira/domain/knowledge'
import { team } from '../../../../../../../composables/useSession'
import ChoiceBar from '../../../../../../../components/ChoiceBar/index.vue'
import { ServerOptions } from '../../../../../../resources/mcp/ui'
const { config } = defineProps<{ config: AgentConfig }>()
const keyword = ref('')
const groups = ['工具', '只读资源', '已选择']
const items = computed(() => {
  const catalog = serverCatalog(team.value)
  const candidates: McpChoice[] = catalog.filter((g) => g.enabled).flatMap((g) => g.tools)
  for (const s of team.value.services) {
    if (isLibrary(s) || !s.enabled) continue
    for (const c of s.capabilities) {
      if (c.kind === 'resource' || (s.managedApi && bindingState(config, { s, c }) === 'checked'))
        candidates.push({ s, c })
    }
  }
  return candidates
    .filter(({ s, c }) => s.enabled && s.allowed.includes(c.id))
    .map((o) => ({
      ...o,
      group: o.c.kind === 'tool' ? '工具' : '只读资源',
      checked: ['checked', 'stale'].includes(bindingState(config, o)),
      display: o.s.labels?.[o.c.id],
      reason: choiceIssue(team.value, config, o),
    }))
})
const tab = ref(items.value.some((i) => i.group === '工具') ? '工具' : '只读资源')
function matches(group: string) {
  return items.value.filter((i) => (group === '已选择' ? i.checked : i.group === group))
}
const visible = computed(() => {
  const q = keyword.value.toLowerCase().trim()
  return matches(tab.value).filter(
    ({ server, s, c, display }) =>
      !q ||
      [server?.name, server?.description, s.name, c.name, c.desc, display?.label, display?.purpose].some(
        (v) => v?.toLowerCase().includes(q),
      ),
  )
})
const catalog = computed(() => {
  const map = new Map<string, { id: string; name: string; subtitle: string; tools: McpChoice[] }>()
  for (const option of visible.value) {
    const { server, s } = option
    const id = server?.id || s.id
    if (!map.has(id))
      map.set(id, {
        id,
        name: server?.name || s.name,
        subtitle: server
          ? '团队 MCP · v' + server.v
          : s.managedApi
            ? '原有直接绑定'
            : s.type === 'sample'
              ? '本地示例'
              : s.document
                ? '资料'
                : '已接入',
        tools: [],
      })
    map.get(id)!.tools.push(option)
  }
  return Array.from(map.values())
})
function choose(group: string) {
  tab.value = group
  keyword.value = ''
}
</script>
<template>
  <div class="stack">
    <template v-if="items.length">
      <ChoiceBar label="MCP 能力类型" :options="groups" :selected="tab" @select="choose"
        ><template #default="{ value }"> · {{ matches(value).length }}</template></ChoiceBar
      >
      <input
        type="search"
        v-model="keyword"
        aria-label="搜索 MCP 能力"
        placeholder="按服务、工具或用途搜索"
      />
      <p class="hint" v-if="tab === '工具'">
        按服务选择工具。批量勾选只包含可用的只读工具，写入工具需逐个确认。服务以后新增的工具不会自动选中。
      </p>
      <p v-if="!visible.length" class="hint">
        {{
          keyword
            ? '没有匹配的项目，请调整关键词。'
            : tab === '已选择'
              ? '还没有选中任何项目。'
              : '暂无可用项目，请联系管理员授权。'
        }}
      </p>
      <ServerOptions
        v-for="entry in catalog"
        :key="entry.id"
        :title="entry.name"
        :subtitle="entry.subtitle"
        :tools="entry.tools"
        :config="config"
        :filtered="!!keyword.trim()"
      />
    </template>
    <p v-else class="info">还没有获授权的 MCP 服务。请管理员接入已有 MCP，或将接口工具加入服务并授权。</p>
  </div>
</template>
