<script setup lang="ts">
import { useInboxBadge } from '../../composables/useInboxBadge'
const unread = useInboxBadge()
</script>
<template>
  <span
    v-if="unread"
    class="badge"
    :title="'站内未读 ' + unread + ' 条'"
    :aria-label="'站内未读 ' + unread + ' 条'"
    >{{ unread > 99 ? '99+' : unread }}</span
  >
</template>
