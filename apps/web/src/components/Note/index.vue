<script setup lang="ts">
import { ui } from '../../composables/useUi'
import { CheckCircle2, CircleAlert } from '@lucide/vue'
defineProps<{ inline?: boolean }>()
</script>
<template>
  <Transition name="toast"
    ><div
      v-if="ui.toast"
      class="status-note"
      :class="{ fault: ui.error, inline }"
      role="status"
      @click="ui.toast = ''"
    >
      <component :is="ui.error ? CircleAlert : CheckCircle2" />{{ ui.toast }}
    </div></Transition
  >
</template>
<style scoped>
.status-note {
  position: fixed;
  top: 24px;
  overflow-wrap: anywhere;
  left: 50%;
  transform: translateX(-50%);
  background: white;
  color: var(--ink);
  box-shadow:
    0 6px 36px #19184621,
    0 1px 5px #19184608;
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 11px 18px;
  max-width: min(92vw, 540px);
  width: max-content;
  display: flex;
  align-items: center;
  gap: 9px;
  z-index: 2000;
  font-size: 14px;
  cursor: pointer;
}
.status-note svg {
  color: var(--green);
  flex-shrink: 0;
  width: 19px;
  height: 19px;
}
.status-note.fault svg {
  color: var(--red);
}
.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.16s ease;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
}

/* In a modal or the editor, preserve the title and action bar at every width. */
.status-note.inline {
  position: static;
  transform: none;
  align-self: center;
  flex: 0 0 auto;
  max-height: 20dvh;
  overflow-y: auto;
  margin: 16px 0 0;
  max-width: min(calc(100% - 36px), 540px);
  padding: 9px 12px;
  box-shadow: none;
  font-size: 13px;
}
@media (max-width: 820px) {
  .status-note:not(.inline) {
    top: auto;
    bottom: max(16px, env(safe-area-inset-bottom));
    max-height: 25dvh;
    overflow-y: auto;
  }
}
</style>
