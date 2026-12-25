<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { ArrowLeft, ArrowUpRight } from '@lucide/vue'
import { liveOf, type Agent } from '@mira/domain/types'
import { selectedFor, removeChoice, type McpEntry } from '@mira/domain/mcp-bindings'
import type { AgentConfig } from '@mira/contracts/agents'
import { act } from '../../../../../composables/useWorkspace'
import { go } from '../../../../../router/navigation'
import { team } from '../../../../../composables/useSession'
import { ui } from '../../../../../composables/useUi'
import { clone } from '../../../../../utils/clone'
import Modal from '../../../../../components/Modal/index.vue'
import ServerOptions from '../ServerOptions/index.vue'
import { serverUsage } from '../../composables/serverUsage'
const props = defineProps<{ entry: McpEntry }>()
const emit = defineEmits<{ close: [] }>()
const query = ref('')
const selected = shallowRef<Agent>()
const draft = ref<AgentConfig>()
const usage = computed(() => serverUsage(props.entry, team.value.agents))
const agents = computed(() =>
  team.value.agents
    .filter((a) => a.draft.name.toLowerCase().includes(query.value.trim().toLowerCase()))
    .map((agent) => ({ agent, used: usage.value.find((u) => u.agent.id === agent.id) }))
    .sort((a, b) => Number(!!b.used) - Number(!!a.used)),
)
const count = computed(() => (draft.value ? selectedFor(draft.value, props.entry).length : 0))
const changed = computed(
  () =>
    !!draft.value && JSON.stringify(selected.value?.draft.services) !== JSON.stringify(draft.value.services),
)
const why = computed(() => {
  if (ui.pending) return '正在保存，请等待'
  if (!changed.value) return '请先选择或移除工具'
  if (
    !selected.value ||
    team.value.agents.find((a) => a.id === selected.value?.id)?.rev !== selected.value.rev
  )
    return 'Agent 已更新，请重新打开再编辑'
  return ''
})
function select(a: Agent) {
  selected.value = a
  draft.value = clone(a.draft)
}
function reset() {
  if (changed.value && !window.confirm('放弃本次绑定修改？')) return false
  draft.value = undefined
  selected.value = undefined
  return true
}
function exit() {
  if (!ui.pending && reset()) emit('close')
}
function remove() {
  if (!draft.value) return
  for (const { source, id } of selectedFor(draft.value, props.entry)) removeChoice(draft.value, source, id)
}
async function save() {
  const a = selected.value
  if (!draft.value || !a || why.value) return
  if (
    await act(
      { op: 'agent.save', id: a.id, rev: a.rev, config: clone(draft.value) },
      '已更新 Agent 草稿，试跑并发布后生效',
    )
  ) {
    selected.value = undefined
    draft.value = undefined
  }
}
</script>
<template>
  <Modal :title="entry.name + ' · 内部 Agent'" :exit="exit" :width="695">
    <div class="stack" v-if="selected && draft">
      <div class="row wrap">
        <button class="text-btn" @click="reset"><ArrowLeft />返回</button>
        <h3 class="grow">{{ draft.name }}</h3>
        <button v-if="count" class="text-btn danger-text" @click="remove">解除本服务绑定</button>
      </div>
      <p class="info">
        只更新此 Agent 的草稿。{{
          liveOf(selected) ? '在线版本会保持原样，重新发布后生效。' : '首次使用前需试跑并发布。'
        }}
      </p>
      <p class="info warn" v-if="entry.missing.length">部分工具版本失效。请先解除旧绑定并更新服务。</p>
      <ServerOptions :title="entry.name" :config="draft" :tools="entry.tools" />
    </div>
    <div v-else class="stack">
      <p class="hint">已关联 {{ usage.length }} 个 Agent。实际调用还会检查运行环境、调用人和业务授权。</p>
      <input type="search" v-model="query" aria-label="搜索本团队 Agent" placeholder="搜索本团队 Agent" />
      <div class="row item" v-for="{ agent, used } of agents" :key="agent.id">
        <div class="grow">
          <strong>{{ agent.draft.name }}</strong>
          <p class="hint" v-if="used">
            草稿 {{ used.draft }} 个工具 · 在线 {{ used.live }} 个工具{{
              used.test ? ' · 试点 ' + used.test + ' 个工具' : ''
            }}
          </p>
          <p class="hint" v-else>{{ agent.draft.description || '未绑定' }}</p>
        </div>
        <button v-if="used" class="text-btn" @click="go('edit/' + agent.id)">
          打开 Agent<ArrowUpRight />
        </button>
        <Btn
          class="secondary sm"
          :why="!entry.enabled && !used ? '请先启用此服务再绑定 Agent' : ''"
          @click="select(agent)"
          >{{ used ? '调整绑定' : '选择工具' }}</Btn
        >
      </div>
      <p v-if="!agents.length" class="hint">{{ query ? '没有匹配的 Agent。' : '请先创建一个 Agent。' }}</p>
    </div>
    <template #footer>
      <button class="secondary" @click="exit">{{ selected ? '取消' : '关闭' }}</button>
      <Btn class="primary" v-if="selected" :why="why" @click="save">保存到 Agent 草稿</Btn>
    </template>
  </Modal>
</template>
<style scoped>
.item {
  border-top: 1px solid var(--line);
  padding-top: 14px;
  overflow-wrap: anywhere;
}
.item .grow {
  min-width: 0;
}
.item button {
  flex: none;
}
</style>
