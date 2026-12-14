<script setup lang="ts">
defineOptions({ inheritAttrs: false })
defineProps<{ why?: string | false }>()
</script>
<template>
  <span v-if="why" class="btn-holder" :title="why" :aria-label="why" tabindex="0">
    <button type="button" v-bind="$attrs" disabled><slot /></button>
  </span>
  <button v-else type="button" v-bind="$attrs"><slot /></button>
</template>
<style scoped>
button:disabled {
  pointer-events: none;
}
</style>
