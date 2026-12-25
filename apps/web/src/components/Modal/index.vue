<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue'
import Note from '../Note/index.vue'
import { X } from '@lucide/vue'
import { close as dismiss, ui } from '../../composables/useUi'
const props = defineProps<{
  title: string
  width?: number
  side?: boolean
  flush?: boolean
  workspace?: boolean
  exit?: () => void
}>()
const dialog = ref<HTMLDialogElement>()
const hide = () => (props.exit ? props.exit() : dismiss())
onMounted(() => {
  dialog.value?.showModal()
  ui.modalCount++
  document.body.style.overflow = 'hidden'
})
onBeforeUnmount(() => {
  dialog.value?.close()
  ui.modalCount--
  if (!ui.modalCount) document.body.style.overflow = ''
})
</script>
<template>
  <dialog
    ref="dialog"
    class="modal"
    :class="{ drawer: side, flush, workspace }"
    :style="{ width: workspace ? '100vw' : (width || 480) + 'px' }"
    :aria-label="title"
    @cancel.prevent="hide"
    @click.self="hide"
  >
    <div class="dialog-inner">
      <slot name="header"
        ><header>
          <h2>{{ title }}</h2>
          <button class="ico" aria-label="关闭" @click="hide"><X /></button></header
      ></slot>
      <Note :inline="!workspace" :class="{ workspaceNote: workspace }" />
      <div class="dialog-body"><slot /></div>
      <footer v-if="$slots.footer"><slot name="footer" /></footer>
      <slot name="extra" />
    </div>
  </dialog>
</template>
