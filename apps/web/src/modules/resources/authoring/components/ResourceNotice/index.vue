<script setup lang="ts">
import type { ResourceAction } from '../../composables/useResourceAction'
defineProps<{ op: ResourceAction; retryLabel?: string }>()
</script>

<template>
  <section v-if="op.busy || op.key || op.error || op.success" class="p-stack" aria-live="polite">
    <span v-if="op.busy" role="status">正在处理…</span>
    <span v-else-if="op.error" class="p-error" role="alert">{{ op.error }}</span>
    <span v-else-if="op.success" class="p-success" role="status">{{ op.success }}</span>
    <div v-if="op.key" class="p-row">
      <Btn class="secondary" :why="op.busy && '请等待核对完成'" @click="op.retry">{{
        retryLabel ?? '按原操作号核对'
      }}</Btn>
      <details>
        <summary>查看操作号</summary>
        <code>{{ op.key }}</code>
      </details>
    </div>
  </section>
</template>
