<script setup lang="ts">
import { onBeforeUnmount, ref, nextTick } from 'vue'
const props = defineProps<{ align?: 'right' | 'left'; width?: number }>()
const opened = ref(false),
  button = ref<HTMLElement>(),
  panel = ref<HTMLElement>()
const pos = ref({ left: '0px', top: '0px' })
function hide() {
  opened.value = false
  window.removeEventListener('pointerdown', outside, true)
  window.removeEventListener('scroll', scroll, true)
  window.removeEventListener('resize', hide)
  window.removeEventListener('keydown', keys)
}
function outside(e: Event) {
  if (!panel.value?.contains(e.target as Node) && !button.value?.contains(e.target as Node)) hide()
}
function scroll(e: Event) {
  if (!panel.value?.contains(e.target as Node)) hide()
}
function keys(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    hide()
    button.value?.querySelector('button')?.focus()
  }
}
async function toggle() {
  if (opened.value) return hide()
  opened.value = true
  await nextTick()
  const rect = button.value!.getBoundingClientRect()
  const { width, height } = panel.value!.getBoundingClientRect()
  const x = props.align === 'left' ? rect.left : rect.right - width
  const y = window.innerHeight - rect.bottom >= height + 12 ? rect.bottom + 6 : rect.top - height - 5
  pos.value = {
    left: Math.max(8, Math.min(window.innerWidth - width - 8, x)) + 'px',
    top: Math.max(8, y) + 'px',
  }
  window.addEventListener('pointerdown', outside, true)
  window.addEventListener('scroll', scroll, true)
  window.addEventListener('resize', hide)
  window.addEventListener('keydown', keys)
}
onBeforeUnmount(hide)
</script>
<template>
  <span ref="button" class="pop-anchor" @click="toggle"><slot name="trigger" :open="opened" /></span>
  <Teleport to="body"
    ><div
      v-if="opened"
      ref="panel"
      class="popover"
      :style="{ ...pos, width: (width || 174) + 'px' }"
      @click="hide"
    >
      <slot /></div
  ></Teleport>
</template>
