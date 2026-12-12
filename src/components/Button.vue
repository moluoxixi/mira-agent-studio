<script setup lang="ts">
import { ref } from 'vue'
defineOptions({ inheritAttrs: false })
defineProps<{ why?: string | false; tip?: string }>()
const pos = ref({ left: '', top: '' })
const top = ref(false)
function locate(e: Event) {
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
  top.value = box.top > 74
  pos.value = {
    left: Math.max(115, Math.min(window.innerWidth - 115, box.left + box.width / 2)) + 'px',
    top: (top.value ? box.top - 6 : box.bottom + 6) + 'px',
  }
}
</script>
<template>
  <span
    v-if="why || tip"
    class="btn-holder"
    :tabindex="why ? 0 : undefined"
    :aria-label="why || tip"
    @mouseenter="locate"
    @focusin="locate"
  >
    <button
      type="button"
      v-bind="$attrs"
      :disabled="!!why"
      :aria-label="($attrs['aria-label'] as string) || tip || undefined"
    >
      <slot />
    </button>
    <span class="tooltip" role="tooltip" :style="pos" :class="{ above: top }">{{ why || tip }}</span>
  </span>
  <button v-else type="button" v-bind="$attrs"><slot /></button>
</template>
