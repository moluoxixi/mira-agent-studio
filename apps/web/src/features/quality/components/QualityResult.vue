<script setup lang="ts">
import { costLabel, type TrialResult } from '@mira/domain/quality-report'
defineProps<{ result: TrialResult }>()
</script>
<template>
  <div class="details stack small">
    <p class="hint">
      {{ result.required ? '必过' : '选做' }} ·
      {{ result.runId ? '试跑 ' + result.runId + ' · ' + costLabel(result.cost) : '未执行' }}
    </p>
    <p v-if="result.data"><b>样例</b> {{ result.data }}</p>
    <p><b>预期</b> {{ result.expected }}</p>
    <p v-if="result.receipt">
      <b>模拟回执</b> {{ result.receipt.operation }} {{ result.receipt.key }} · {{ result.receipt.status }} ·
      {{ result.receipt.count }} 笔
    </p>
    <p v-for="m in result.misses" :key="'miss' + m" class="danger-text">缺少或未确认 · {{ m }}</p>
    <p v-for="h in result.hits" :key="'hit' + h" class="danger-text">冲突 · {{ h }}</p>
    <div v-if="result.actual">
      <b>实际回答</b>
      <pre>{{ result.actual }}</pre>
    </div>
  </div>
</template>
<style scoped>
.details {
  font-size: 13px;
  overflow-wrap: anywhere;
  padding-top: 8px;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 260px;
  overflow: auto;
  background: var(--muted);
  padding: 12px;
  border-radius: 8px;
  margin: 8px 0 0;
}
</style>
