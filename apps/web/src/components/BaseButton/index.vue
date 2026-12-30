<script setup lang="ts">
import { ref } from 'vue'
import { NButton, type ButtonProps } from 'naive-ui'
import ControlHint from '../ControlHint/index.vue'

defineOptions({ inheritAttrs: false })
defineProps<{
  why?: string | false
  tip?: string
  id?: string
  type?: ButtonProps['type']
  attrType?: ButtonProps['attrType']
}>()
const button = ref<InstanceType<typeof NButton>>()
defineExpose({
  get element(): HTMLButtonElement | undefined {
    return button.value?.$el
  },
})
</script>
<template>
  <ControlHint :why="why" :tip="tip" :target-id="id" v-slot="{ controlId, description }">
    <NButton
      ref="button"
      v-bind="$attrs"
      :type="type"
      :attr-type="attrType"
      :id="controlId"
      :disabled="!!why"
      :aria-label="($attrs['aria-label'] as string) || tip || undefined"
      :aria-describedby="description || ($attrs['aria-describedby'] as string)"
    >
      <slot />
    </NButton>
  </ControlHint>
</template>
