<script setup lang="ts" generic="T extends string | number">
import { computed, ref, useId } from 'vue'
import { NSelect, type SelectInst, type SelectOption } from 'naive-ui'
import ControlHint from '../ControlHint/index.vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  value?: T | null
  options: SelectOption[] | Record<string, string>
  required?: boolean
  id?: string
  ariaLabel?: string
  why?: string | false
}>()
const emit = defineEmits<{ 'update:value': [value: T] }>()
const control = ref<SelectInst>()
const expanded = ref(false)
const menuId = useId()
// Naive UI also labels the idle arrow "loading" inside the field's label.
const vDecorativeArrow = {
  mounted(el: HTMLElement) {
    el.querySelector('.n-base-suffix[aria-label="loading"]')?.setAttribute('aria-hidden', 'true')
  },
}
const items = computed(() =>
  Array.isArray(props.options)
    ? props.options
    : Object.entries(props.options).map(([value, label]) => ({ value, label })),
)
function select(value: T) {
  if (!props.why && value !== props.value) emit('update:value', value)
}
defineExpose({ focus: () => control.value?.focus() })
</script>

<template>
  <ControlHint :why="why" :target-id="id" v-slot="{ controlId, description }">
    <NSelect
      v-decorative-arrow
      ref="control"
      v-bind="$attrs"
      filterable
      :disabled="!!why"
      :fallback-option="false"
      :value="value ?? null"
      :options="items"
      :menu-props="{ id: menuId, role: 'listbox' }"
      :node-props="(option) => ({ role: 'option', 'aria-selected': option.value === value })"
      :input-props="{
        id: controlId,
        role: 'combobox',
        'aria-expanded': expanded,
        'aria-controls': expanded ? menuId : undefined,
        'aria-autocomplete': 'list',
        'aria-label': ariaLabel,
        'aria-describedby': description,
        'aria-required': required,
        required: required && (value == null || value === ''),
        autocomplete: 'off',
      }"
      @input.stop
      @update:show="expanded = $event"
      @update:value="select"
    />
  </ControlHint>
</template>
