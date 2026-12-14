<script setup lang="ts">
defineOptions({ inheritAttrs: false })
defineProps<{ why?: string | false }>()
</script>
<template>
  <span class="log-button" :title="why || undefined">
    <Btn v-bind="$attrs" :why="why"><slot /></Btn>
  </span>
</template>
<style scoped>
.log-button {
  display: inline-flex;
  max-width: 100%;
  min-width: 0;
}
</style>
