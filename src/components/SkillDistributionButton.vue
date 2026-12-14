<script setup lang="ts">
import Button from './Button.vue'
defineOptions({ inheritAttrs: false })
defineProps<{ why?: string | false; tip?: string }>()
</script>
<template>
  <span class="distribution-button" :title="why || undefined">
    <Button v-bind="$attrs" :why="why" :tip="tip"><slot /></Button>
  </span>
</template>
<style scoped>
.distribution-button {
  display: inline-flex;
  max-width: 100%;
  min-width: 0;
}
.distribution-button :deep(button:disabled) {
  pointer-events: none;
}
</style>
