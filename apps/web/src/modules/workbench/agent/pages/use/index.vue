<script setup lang="ts">
import { ChevronRight } from '@lucide/vue'
import { liveOf } from '@mira/domain/types'
import { active, go } from '../../../../../router/navigation'
import { Chat } from '../../../chat/ui'
</script>
<template>
  <section class="standalone" v-if="active?.live">
    <div class="line row">
      <button class="text-btn" @click="go('agents')">Agent 中心</button><ChevronRight :size="16" /><span
        class="ellipsis"
        >{{ liveOf(active)?.config.name }}</span
      >
    </div>
    <Chat :agent="active" mode="live" />
  </section>
</template>
