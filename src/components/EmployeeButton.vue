<script setup lang="ts">
import Button from './Button.vue'
defineOptions({ inheritAttrs: false })
defineProps<{ why?: string | false; tip?: string }>()
</script>

<template>
  <span v-if="why" class="employee-control" :title="why">
    <Button v-bind="$attrs" :why="why" :tip="tip"><slot /></Button>
  </span>
  <Button v-else v-bind="$attrs" :tip="tip"><slot /></Button>
</template>
<style scoped>
.employee-control {
  display: inline-flex;
  max-width: 100%;
}
</style>
