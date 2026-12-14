<script setup lang="ts">
import Button from './Button.vue'
defineOptions({ inheritAttrs: false })
defineProps<{ why?: string | false }>()
</script>
<template>
  <span class="gateway-action" :title="why || undefined">
    <Button v-bind="$attrs" :why="why"><slot /></Button>
  </span>
</template>
<style scoped>
.gateway-action {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
}
</style>
