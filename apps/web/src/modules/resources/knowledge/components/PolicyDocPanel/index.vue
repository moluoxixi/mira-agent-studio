<script setup lang="ts">
import { ref, watch, onBeforeUnmount } from 'vue'
import { requestPolicyDoc } from '../../api'
import { attempt, toast } from '../../../../../composables/useUi'
import { team, state } from '../../../../../composables/useSession'
import { refresh } from '../../../../../composables/useWorkspace'
import type { Service } from '@mira/contracts/mcp'
import type { PolicyBoard, PolicyMutation } from '@mira/domain/policy-doc'
import PolicyDocRules from '../PolicyDocRules/index.vue'
import PolicyDocReviews from '../PolicyDocReviews/index.vue'
import PolicyDocLinks from '../PolicyDocLinks/index.vue'
const props = defineProps<{ library?: Service; area: string }>()
const board = ref<PolicyBoard>()
const failed = ref(false)
let seq = 0
onBeforeUnmount(() => {
  seq++
})
async function load() {
  const id = ++seq
  board.value = undefined
  failed.value = false
  try {
    const result = await requestPolicyDoc<PolicyBoard>({
      team: team.value.id,
      op: 'board',
      id: props.library?.id,
    })
    if (id === seq) board.value = result
  } catch {
    if (id === seq) failed.value = true
  }
}
watch(
  () =>
    [
      team.value.id,
      state.value.me.id,
      props.library?.id,
      props.library?.knowledgeRevision,
      props.library?.at,
      props.area,
    ].join('/'),
  load,
  { immediate: true },
)
const mutate: PolicyMutation = async (input, success) => {
  const space = team.value.id
  const user = state.value.me.id
  let stale = false
  const result = await attempt(async () => {
    try {
      return await requestPolicyDoc({ team: space, id: props.library?.id, ...input })
    } catch (error) {
      stale = [401, 403, 404, 409].includes((error as { status: number }).status)
      throw error
    }
  })
  if (space !== team.value.id || user !== state.value.me.id) return false
  if (result || stale) {
    await attempt(() => refresh())
    if (result) toast(success)
    await load()
  }
  return !!result
}
</script>
<template>
  <section class="stack policy-panel">
    <div class="row wrap">
      <h2 class="grow">{{ area }}</h2>
      <button class="text-btn" @click="load">刷新列表</button>
    </div>
    <p class="info warn" v-if="failed">无法获取最新授权或资料，已隐藏旧内容。请刷新后重试。</p>
    <p class="hint" v-else-if="!board">正在复核当前权限…</p>
    <PolicyDocLinks
      v-else-if="area === '原库接入'"
      :library="library"
      :links="board.links"
      :mutate="mutate"
    />
    <PolicyDocReviews v-else-if="area === '复核待办'" :board="board" :mutate="mutate" />
    <PolicyDocRules v-else-if="library" :library="library" :board="board" :mutate="mutate" />
  </section>
</template>
<style scoped>
.policy-panel,
.policy-panel :deep(.grow),
.policy-panel :deep(.field) {
  min-width: 0;
  overflow-wrap: anywhere;
}
.policy-panel :deep(.policy-grid) {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr));
  gap: 14px;
}
.policy-panel :deep(.policy-item) {
  border-top: 1px solid var(--line);
  padding-top: 14px;
}
.policy-panel :deep(input[type='checkbox']) {
  width: 16px;
  height: 16px;
  accent-color: var(--purple);
  flex-shrink: 0;
}
.policy-panel :deep(.field input),
.policy-panel :deep(.field select) {
  min-width: 0;
  max-width: 100%;
}
.policy-panel :deep(.policy-agree) {
  font-size: 13px;
  line-height: 1.65;
  align-items: flex-start;
}
.policy-panel :deep(.policy-agree input) {
  margin-top: 3px;
}
</style>
