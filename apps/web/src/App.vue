<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { LoaderCircle } from '@lucide/vue'
import Empty from './components/Empty/index.vue'
import Platform from './layouts/Workbench/Platform.vue'
import type { PlatformRoute } from './router/routes'
import { detectPlatform, explain } from './utils/request/platform'

defineProps<{ routes: PlatformRoute[] }>()
const ready = ref(false)
const problem = ref('')
async function boot() {
  problem.value = ''
  try {
    await detectPlatform()
    ready.value = true
  } catch (error) {
    problem.value = explain(error)
  }
}
onMounted(boot)
</script>
<template>
  <Platform v-if="ready" :routes="routes" />
  <div v-else-if="problem" class="center-screen" role="alert">
    <Empty title="无法连接工作台" :detail="problem"><Btn class="primary" @click="boot">重新连接</Btn></Empty>
  </div>
  <div v-else class="center-screen" role="status" aria-label="检查工作台配置">
    <LoaderCircle class="spin" color="var(--purple)" />
  </div>
</template>
