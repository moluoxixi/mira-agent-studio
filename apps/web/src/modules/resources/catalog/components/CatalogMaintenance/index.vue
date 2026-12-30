<script setup lang="ts">
import { can } from '../../../../../utils/request/platform'
import CatalogHealth from '../CatalogHealth/index.vue'
import TermEditor from '../TermEditor/index.vue'
import ReviewQueue from '../ReviewQueue/index.vue'

defineProps<{ showHealth: boolean }>()
</script>

<template>
  <details
    v-if="
      can('capabilities.terms') ||
      can('capabilities.aliases') ||
      can('capabilities.repair') ||
      (can('capabilities.reviewDescription') && can('capabilities.describe'))
    "
    :open="showHealth"
    class="p-panel"
  >
    <summary>目录维护</summary>
    <div class="p-stack">
      <CatalogHealth v-if="can('capabilities.repair')" :show-health="showHealth" />
      <TermEditor v-if="can('capabilities.terms') || can('capabilities.aliases')" />
      <ReviewQueue v-if="can('capabilities.reviewDescription') && can('capabilities.describe')" />
    </div>
  </details>
</template>

<style scoped>
summary {
  cursor: pointer;
  font-weight: 600;
}
.p-stack {
  margin-top: 16px;
}
</style>
