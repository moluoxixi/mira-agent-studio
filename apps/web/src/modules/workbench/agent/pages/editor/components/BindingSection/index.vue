<script setup lang="ts">
import { Plus } from '@lucide/vue'
defineProps<{ title: string; action: string; empty: string; hasItems: boolean; hint?: string }>()
defineEmits<{ pick: [] }>()
</script>
<template>
  <section class="stack small">
    <div class="row wrap">
      <slot name="icon" />
      <h3>{{ title }}</h3>
      <small>{{ hint || '选填' }}</small>
      <button type="button" class="text-btn push" @click="$emit('pick')"><Plus />{{ action }}</button>
    </div>
    <p class="muted" v-if="!hasItems">{{ empty }}</p>
    <slot />
  </section>
</template>
