<script setup lang="ts">
defineProps<{ changes: { name: string; mine: string; saved: string }[] }>()
</script>

<template>
  <div v-for="change in changes" :key="change.name" class="p-stack comparison">
    <strong>{{ change.name }}</strong>
    <div class="p-grid">
      <div>
        <span class="p-muted">当前输入</span>
        <pre>{{ change.mine }}</pre>
      </div>
      <div>
        <span class="p-muted">服务器新修订</span>
        <pre>{{ change.saved }}</pre>
      </div>
    </div>
  </div>
</template>
<style scoped>
.comparison {
  border-top: 1px solid var(--line);
  padding-top: 12px;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 260px;
  overflow: auto;
}
</style>
