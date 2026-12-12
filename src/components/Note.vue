<script setup lang="ts">
import { ui } from '../studio'
import { CheckCircle2, CircleAlert } from '@lucide/vue'
</script>
<template>
  <Transition name="toast"
    ><div
      v-if="ui.toast"
      class="notice"
      :class="{ noticeError: ui.error }"
      role="status"
      @click="ui.toast = ''"
    >
      <component :is="ui.error ? CircleAlert : CheckCircle2" />{{ ui.toast }}
    </div></Transition
  >
</template>
