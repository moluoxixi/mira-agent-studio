<script setup lang="ts">
import { FolderOpen } from '@lucide/vue'
defineProps<{ title: string; detail?: string }>()
</script>
<template>
  <div class="empty">
    <div class="empty-mark"><FolderOpen /></div>
    <h3>{{ title }}</h3>
    <p v-if="detail">{{ detail }}</p>
    <slot />
  </div>
</template>
