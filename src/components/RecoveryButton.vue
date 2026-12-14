<script setup lang="ts">
defineOptions({ inheritAttrs: false })
defineProps<{ why?: string | false; tip?: string }>()
</script>
<template>
  <span v-if="why" class="btn-holder" :title="why" :aria-label="why" tabindex="0">
    <button type="button" v-bind="$attrs" disabled><slot /></button>
  </span>
  <Btn v-else :tip="tip" v-bind="$attrs"><slot /></Btn>
</template>
<style scoped>
button:disabled {
  pointer-events: none;
}
</style>
