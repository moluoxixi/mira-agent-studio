<script setup lang="ts">
import { can } from '../../../../../utils/request/platform'
import CatalogHealth from '../CatalogHealth/index.vue'
import TermEditor from '../TermEditor/index.vue'
import ReviewQueue from '../ReviewQueue/index.vue'
</script>

<template>
  <section
    v-if="
      can('capabilities.terms') ||
      can('capabilities.aliases') ||
      can('capabilities.repair') ||
      (can('capabilities.reviewDescription') && can('capabilities.describe'))
    "
    class="p-panel p-stack"
    aria-label="目录维护"
  >
    <h2>目录维护</h2>
    <TermEditor v-if="can('capabilities.terms') || can('capabilities.aliases')" />
    <ReviewQueue v-if="can('capabilities.reviewDescription') && can('capabilities.describe')" />
    <CatalogHealth v-if="can('capabilities.repair')" />
  </section>
</template>
