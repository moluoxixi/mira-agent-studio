<script setup lang="ts">
import { LoaderCircle } from '@lucide/vue'
import type { WorkItem } from '@mira/domain/web'
import { taskStatus } from '../../presentation'
defineProps<{ job: Pick<WorkItem, 'status' | 'actions'>; connection?: string }>()
</script>
<template>
  <span class="pill" :class="job.status"
    ><LoaderCircle v-if="job.status === 'running'" class="spin" />{{ taskStatus(job) }}</span
  >
  <span v-if="connection" class="connection" role="status" :class="{ live: connection === '实时更新' }">{{
    connection
  }}</span>
</template>
<style scoped>
.connection {
  font-size: 12px;
  color: var(--text);
  display: inline-flex;
  gap: 6px;
  align-items: center;
}
.connection:before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--soft);
}
.connection.live:before {
  background: var(--green);
}
</style>
