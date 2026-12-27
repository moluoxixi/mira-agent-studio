<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ why?: string | false; tip?: string }>()
const id = useId()
const actionId = id + '-action'
const anchor = ref<HTMLElement>()
const tooltip = ref<HTMLElement>()
const visible = ref(false)
const pos = ref({ left: '', top: '' })
let hover = false
let focused = false

// Keep the hint inside native dialogs. Measure the rendered explanation because
// a multi-line denial needs more room than a short label.
function locate() {
  if (!anchor.value || !tooltip.value || !visible.value) return
  const box = anchor.value.getBoundingClientRect()
  const { width, height } = tooltip.value.getBoundingClientRect()
  const left = Math.min(innerWidth - width - 8, box.left + (box.width - width) / 2)
  const top =
    box.top >= height + 14 ? box.top - height - 6 : Math.min(innerHeight - height - 8, box.bottom + 6)
  pos.value = { left: Math.max(8, left) + 'px', top: Math.max(8, top) + 'px' }
}
function show() {
  if (visible.value) return
  visible.value = true
  void nextTick(locate)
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
  () => [props.why, props.tip],
  () => {
    if (!props.why && !props.tip) {
      hover = focused = false
      hide()
    } else if (visible.value) void nextTick(locate)
  },
)
onBeforeUnmount(hide)
</script>
<template>
  <span
    v-if="why || tip"
    ref="anchor"
    class="btn-holder"
    :tabindex="why ? 0 : undefined"
    :role="why ? 'group' : undefined"
    :aria-labelledby="why ? ($attrs.id as string) || actionId : undefined"
    :aria-describedby="why ? id : undefined"
    @mouseenter="pointer(true)"
    @mouseleave="pointer(false)"
    @focusin="focus"
    @focusout="focus"
    @click="why && show()"
  >
    <button
      type="button"
      v-bind="$attrs"
      :id="($attrs.id as string) || (why ? actionId : undefined)"
      :disabled="!!why"
      :aria-label="($attrs['aria-label'] as string) || tip || undefined"
      :aria-describedby="why ? id : ($attrs['aria-describedby'] as string)"
    >
      <slot />
    </button>
    <span ref="tooltip" :id="id" class="tooltip" role="tooltip" :style="pos" :class="{ visible }">{{
      why || tip
    }}</span>
  </span>
  <button v-else type="button" v-bind="$attrs"><slot /></button>
</template>
