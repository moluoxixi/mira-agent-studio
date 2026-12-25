<script setup lang="ts">
import { computed } from 'vue'
import { LibraryBig } from '@lucide/vue'
import type { AgentConfig } from '@mira/contracts/agents'
import { providerProfile, isLibrary, libraryBindings, searchable, toolBindings } from '@mira/domain/knowledge'
import { team, state } from '../../../../../../../composables/useSession'
const { config } = defineProps<{ config: AgentConfig }>()
const libraries = computed(() =>
  team.value.services.filter(
    (s) =>
      isLibrary(s) &&
      s.enabled &&
      (!s.knowledgeAccess || searchable(s.knowledgeAccess)) &&
      s.capabilities.some((c) => c.kind === 'resource' && s.allowed.includes(c.id)),
  ),
)
const bound = computed(() => libraryBindings(config, team.value.services))
const chosen = computed(
  () =>
    bound.value.length === 1 &&
    libraries.value.find(
      (s) => s.id === bound.value[0].id && bound.value[0].caps.some((c) => s.allowed.includes(c)),
    ),
)
const invalid = computed(() => bound.value.length > 0 && !chosen.value)
const names = computed(() =>
  bound.value.map((b) => team.value.services.find((s) => s.id === b.id)?.name || '不可用').join('、'),
)
function selectLibrary(event: Event) {
  const id = (event.target as HTMLSelectElement).value
  const library = libraries.value.find((s) => s.id === id)
  const cap = library?.capabilities.find((c) => c.kind === 'resource' && library.allowed.includes(c.id))
  if (id && (!library || !cap)) return
  config.services = toolBindings(config, team.value.services)
  if (library && cap) config.library = { id: library.id, caps: [cap.id] }
  else delete config.library
}
</script>
<template>
  <section class="stack small">
    <div class="row wrap">
      <LibraryBig class="purple" :size="19" />
      <h3>知识库</h3>
      <small
        >{{ state.enterprise ? '企业授权' : '平台授权' }} ·
        {{ config.requireLookup ? '与只读工具至少选一项' : '选填' }}</small
      >
    </div>
    <select
      aria-label="绑定知识库"
      :value="invalid ? '__invalid' : chosen ? chosen.id : ''"
      @change="selectLibrary"
    >
      <option v-if="invalid" value="__invalid">需重新选择</option>
      <option value="">不使用知识库</option>
      <option v-for="library in libraries" :key="library.id" :value="library.id">{{ library.name }}</option>
    </select>
    <p v-if="invalid" class="info warn">
      {{ bound.length > 1 ? '旧版本绑定了多个知识库' : '原知识库或检索权限不可用' }}（{{
        names
      }}）。请明确选择要使用的库，或选择不使用知识库。
    </p>
    <p v-else-if="chosen" class="hint">
      {{ chosen.description }}
      {{
        providerProfile(chosen).access === 'whole'
          ? '此来源只支持整库检索。仅明确获准的人员和岗位能使用，无法按文件分隔。'
          : '检索遵循调用者的团队、文档权限和生效版本。'
      }}
    </p>
    <p v-else-if="!libraries.length" class="hint">
      本团队暂无你可以检索的知识库。请在「知识库」中核对当前来源，或联系管理员授权。
    </p>
    <p v-else class="hint">仅列出当前团队中你可以检索的知识库。协作 Agent 也须遵循同一范围。</p>
  </section>
</template>
