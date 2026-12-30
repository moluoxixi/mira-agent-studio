<script setup lang="ts">
import { NInput } from 'naive-ui'

// Keep browser range validation without silently clamping a submitted value.
defineProps<{ modelValue?: number | ''; min?: number; max?: number; required?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: number | ''] }>()
</script>

<template>
  <NInput
    :value="String(modelValue ?? '')"
    :input-props="{ type: 'number', min, max, required }"
    @update:value="emit('update:modelValue', $event === '' ? '' : Number($event))"
  />
</template>
