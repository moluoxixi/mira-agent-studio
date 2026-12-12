<script setup lang="ts">
import type { ResourceFile } from '../../shared/web'
import { BookOpenText, ChevronDown } from '@lucide/vue'
defineProps<{ items?: ResourceFile[]; peers?: boolean }>()
</script>
<template>
  <details v-if="items?.length" class="evidence">
    <summary>
      <BookOpenText :size="15" />{{ peers ? '协作意见' : '查阅原文' }} · {{ items.length }}
      {{ peers ? '份' : '段' }}<ChevronDown :size="14" />
    </summary>
    <div v-for="(e, i) of items" :key="i">
      <strong>[{{ i + 1 }}] {{ e.name }}</strong>
      <p>{{ e.text }}</p>
    </div>
  </details>
</template>
<style scoped>
.evidence {
  margin: 10px 0;
  font-size: 13px;
  min-width: 0;
}
summary {
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--purple);
  font-weight: 550;
  width: fit-content;
}
summary::-webkit-details-marker {
  display: none;
}
details[open] summary svg:last-child {
  transform: rotate(180deg);
}
.evidence div {
  padding: 10px 14px;
  margin-top: 8px;
  border-left: 3px solid #c8bfff;
  border-radius: 0 8px 8px 0;
  background: #f8f7fe;
  overflow-wrap: anywhere;
}
.evidence p {
  white-space: pre-wrap;
  line-height: 1.75;
  margin-top: 5px;
}
</style>
