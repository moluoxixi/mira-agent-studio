<script setup lang="ts">
import { NCheckbox } from 'naive-ui'
import { computed } from 'vue'
import { availableReceiptFields, changeReceiptScope, type Opening } from '../../approval.ts'
import { fieldLabels } from '../../../business/public.ts'

const props = defineProps<{ modelValue: Opening; live: Opening; registered?: string[]; editing: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: Opening] }>()
const editable = computed(
  () =>
    props.editing &&
    props.registered &&
    props.modelValue.tool === 'get_outbound' &&
    ['portal', 'user'].includes(props.modelValue.mode),
)
const changed = computed(
  () =>
    !!props.modelValue.lookupOnly !== !!props.live.lookupOnly ||
    props.modelValue.fields.join(',') !== props.live.fields.join(','),
)
const label = (key: string) =>
  props.modelValue.tool === 'purchase_fulfillment' && key === 'quantity'
    ? '采购数量'
    : (fieldLabels[key] ?? key)
function change(key?: string) {
  if (!editable.value || !props.registered) return
  const next = { ...props.modelValue }
  if (!key && next.mode === 'portal') next.lookupOnly = !next.lookupOnly
  const selected = !key
    ? next.fields
    : next.fields.includes(key)
      ? next.fields.filter((f) => f !== key)
      : [...next.fields, key]
  next.fields = changeReceiptScope(props.registered, selected, !!next.lookupOnly)
  emit('update:modelValue', next)
}
</script>

<template>
  <details :open="!!editable || changed">
    <summary>
      {{ modelValue.lookupOnly ? '仅按业务键找回' : '返回 ' + modelValue.fields.length + ' 个字段' }}
    </summary>
    <small v-if="changed"
      >当前{{ live.lookupOnly ? '仅找回' : '可见' }} · {{ live.fields.map(label).join('、') }}</small
    >
    <small>{{ changed ? '调整后' : '可见' }} · {{ modelValue.fields.map(label).join('、') }}</small>
    <template v-if="editable">
      <NCheckbox
        v-if="modelValue.mode === 'portal'"
        :checked="!!modelValue.lookupOnly"
        @update:checked="change()"
        >仅按业务键找回，禁止按号查单</NCheckbox
      >
      <template v-if="!modelValue.lookupOnly">
        <p>按号查单默认只返回业务号、状态和版本。请选择可额外披露的字段。</p>
        <div class="p-row">
          <NCheckbox
            v-for="field in availableReceiptFields(registered ?? [])"
            :key="field"
            :checked="modelValue.fields.includes(field)"
            @update:checked="change(field)"
            >{{ label(field) }}</NCheckbox
          >
        </div>
      </template>
    </template>
  </details>
</template>

<style scoped>
summary {
  cursor: pointer;
}
small,
p {
  display: block;
  margin-top: 6px;
}
.n-checkbox {
  margin-top: 6px;
}
details[open] {
  flex-basis: 100%;
}
</style>
