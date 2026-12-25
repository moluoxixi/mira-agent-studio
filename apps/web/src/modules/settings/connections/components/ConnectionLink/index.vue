<script setup lang="ts">
import { Settings2 } from '@lucide/vue'
import { go } from '../../../../../router/navigation'
import { state } from '../../../../../composables/useSession'
defineProps<{ compact?: boolean }>()
</script>
<template>
  <button v-if="state.me.operator" :class="compact ? 'text-btn' : 'primary'" @click="go('connections')">
    <Settings2 v-if="!compact" />{{ compact ? '登记连接' : '连接管理' }}
  </button>
</template>
