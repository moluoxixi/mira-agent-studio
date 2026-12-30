<script setup lang="ts">
import { onBeforeUnmount, ref, useId, watch } from 'vue'
import { NTooltip } from 'naive-ui'

const props = defineProps<{ why?: string | false; tip?: string; targetId?: string }>()
const id = useId()
const visible = ref(false)
let hover = false
let focused = false

function show() {
  if (visible.value) return
  visible.value = true
  window.addEventListener('scroll', hide, true)
  window.addEventListener('resize', hide)
  window.addEventListener('keydown', escape)
}
function hide() {
  if (!visible.value) return
  visible.value = false
  window.removeEventListener('scroll', hide, true)
  window.removeEventListener('resize', hide)
  window.removeEventListener('keydown', escape)
}
function escape(e: KeyboardEvent) {
  if (e.key === 'Escape') hide()
}
function pointer(inside: boolean) {
  hover = inside
  if (inside) show()
  else if (!focused) hide()
}
function focus(event: FocusEvent) {
  focused =
    event.type === 'focusin' && (!!props.why || (event.target as HTMLElement).matches(':focus-visible'))
  if (focused) show()
  else if (!hover) hide()
}
watch(
  () => props.why || props.tip,
  (hint) => {
    if (!hint) {
      hover = focused = false
      hide()
    }
  },
)
onBeforeUnmount(hide)
</script>
<template>
  <NTooltip
    v-if="why || tip"
    :show="visible"
    :delay="0"
    display-directive="show"
    content-class="control-tooltip"
    @update:show="pointer"
  >
    <template #trigger>
      <span
        class="control-hint"
        :tabindex="why ? 0 : undefined"
        :role="why ? 'group' : undefined"
        :aria-labelledby="why ? targetId || id + '-control' : undefined"
        :aria-describedby="why ? id : undefined"
        @focusin="focus"
        @focusout="focus"
        @click="why && show()"
      >
        <slot :control-id="targetId || id + '-control'" :description="why ? id : undefined" />
      </span>
    </template>
    <span :id="id" role="tooltip">{{ why || tip }}</span>
  </NTooltip>
  <slot v-else :control-id="targetId" :description="undefined" />
</template>
