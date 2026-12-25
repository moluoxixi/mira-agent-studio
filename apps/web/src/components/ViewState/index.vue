<script setup lang="ts">
import { ui } from '../../composables/useUi'
defineProps<{ error?: Error }>()
function reload() {
  window.location.reload()
}
</script>
<template>
  <div v-if="error" class="info warn stack" role="alert">
    <strong>暂时无法加载，请检查网络后刷新页面。</strong>
    <span v-if="ui.dirty">当前有未保存的内容，请先保留草稿。</span>
    <div><button type="button" class="secondary" @click="reload">刷新页面</button></div>
  </div>
  <div v-else class="info" role="status">正在加载…</div>
</template>
