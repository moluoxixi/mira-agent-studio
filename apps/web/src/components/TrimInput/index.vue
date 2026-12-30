<script setup lang="ts">
import { ref } from 'vue'
import { NInput } from 'naive-ui'

// Keep spaces while typing a multi-word value, as native v-model.trim does.
const model = defineModel<string>()
const editing = ref<string>()
function update(text: string) {
  editing.value = text
  model.value = text.trim()
}
</script>
<template>
  <NInput
    :value="editing !== undefined && editing.trim() === model ? editing : (model ?? '')"
    @update:value="update"
    @blur="editing = undefined"
  />
</template>
