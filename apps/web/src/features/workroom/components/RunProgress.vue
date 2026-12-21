<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { LoaderCircle } from '@lucide/vue'
import { activityLabel } from '@mira/domain/execution'
import type { Activity } from '@mira/contracts/sessions'
const props = defineProps<{ started: number; activity?: Activity; ahead?: number; fallback?: string }>()
const now = ref(Date.now())
const clock = window.setInterval(() => {
  now.value = Date.now()
}, 1000)
onBeforeUnmount(() => window.clearInterval(clock))
const seconds = (time: number) => Math.max(0, Math.floor((now.value - time) / 1000))
const phase = computed(() =>
  props.ahead
    ? '等待本地模型，前面还有 ' + props.ahead + ' 个请求'
    : props.activity
      ? activityLabel(props.activity)
      : props.fallback || '正在准备',
)
</script>
<template>
  <div class="progress row wrap">
    <LoaderCircle class="spin" :size="14" aria-hidden="true" />
    <span role="status">{{ phase }}</span>
    <span class="duration">已用 {{ seconds(started) }} 秒</span>
    <span v-if="activity && seconds(activity.at) >= 15" class="stale"
      >{{ seconds(activity.at) }} 秒没有新进度</span
    >
  </div>
</template>
<style scoped>
.progress {
  color: var(--soft);
  font-size: 12px;
  padding-block: 5px;
  margin-bottom: 6px;
  gap: 8px;
}
.duration,
.stale {
  font-variant-numeric: tabular-nums;
}
.stale {
  color: #9a5311;
}
</style>
