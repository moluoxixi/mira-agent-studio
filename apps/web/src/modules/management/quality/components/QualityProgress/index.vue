<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { LoaderCircle } from '@lucide/vue'
import type { TrialProgress } from '@mira/domain/quality-report'
import { requestQuality } from '../../api'
import { team } from '../../../../../composables/useSession'
const props = defineProps<{ agent: string }>()
const teamId = team.value.id
const progress = ref<TrialProgress | null>()
let closed = false
let timer: number
async function check() {
  try {
    progress.value = await requestQuality<TrialProgress | null>({
      team: teamId,
      op: 'progress',
      agent: props.agent,
    })
    if (!closed) timer = window.setTimeout(check, 2000)
  } catch {
    progress.value = undefined
  }
}
timer = window.setTimeout(check, 500)
onBeforeUnmount(() => {
  closed = true
  window.clearTimeout(timer)
})
</script>
<template>
  <div class="row wrap" role="status">
    <LoaderCircle class="spin" :size="16" />
    <template v-if="progress">
      <progress :max="progress.total" :value="progress.completed" aria-label="试跑进度" />
      已完成 {{ progress.completed }} / {{ progress.total }} 题 · 通过 {{ progress.passed }} 题
    </template>
    <template v-else>正在逐题试跑，完成后显示全部差异。</template>
  </div>
</template>
<style scoped>
progress {
  accent-color: var(--purple);
  max-width: 40%;
  height: 8px;
}
</style>
