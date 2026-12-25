<script setup lang="ts">
import { serviceName, sourceType } from '../../composables/useServices'
import { Cable, ChevronRight } from '@lucide/vue'
import type { Service } from '@mira/contracts/mcp'
import { admin } from '../../../../../permissions/access'
import { show } from '../../../../../composables/useUi'
import ResourceCard from '../../../../../components/ResourceCard/index.vue'
const { service: s } = defineProps<{ service: Service; usage: number }>()
</script>
<template>
  <ResourceCard>
    <div class="row">
      <span class="tile mint"><Cable /></span>
      <div class="grow">
        <h3 class="ellipsis">{{ serviceName(s) }}</h3>
        <small
          >{{ sourceType(s) }} · {{ s.capabilities.filter((c) => c.kind === 'tool').length }} 个工具 ·
          {{ s.capabilities.filter((c) => c.kind === 'resource').length }} 项资源</small
        >
      </div>
      <span class="state-dot" :class="{ live: s.enabled }">{{ s.enabled ? '已启用' : '已停用' }}</span>
    </div>
    <p class="desc">{{ s.description }}</p>
    <p v-if="s.capabilities.length && s.capabilities.every((c) => c.kind === 'resource')" class="hint">
      此服务只提供可直接读取的 MCP 资源，不参与知识库检索。
    </p>
    <div class="row wrap">
      <span class="chip">{{ s.allowed.length }} 项授权</span><small>{{ usage }} 个 Agent 使用</small
      ><button class="text-btn push" @click="show('connect', { id: s.id })">
        {{ admin ? '管理授权' : '查看详情' }}<ChevronRight />
      </button>
    </div>
  </ResourceCard>
</template>
