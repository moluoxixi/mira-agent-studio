<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { NConfigProvider, zhCN, type GlobalThemeOverrides } from 'naive-ui'
import { LoaderCircle } from '@lucide/vue'
import Empty from './components/Empty/index.vue'
import Platform from './layouts/Workbench/Platform.vue'
import type { PlatformRoute } from './router/routes'
import { detectPlatform, explain } from './utils/request/platform'

defineProps<{ routes: PlatformRoute[] }>()
const theme: GlobalThemeOverrides = {
  common: {
    primaryColor: '#634be8',
    primaryColorHover: '#5138d5',
    primaryColorPressed: '#472fc1',
    primaryColorSuppl: '#5941cf',
    errorColor: '#b22e42',
    textColor1: '#20222f',
    textColor2: '#535868',
    borderColor: '#d7dae5',
    borderRadius: '8px',
    heightMedium: '38px',
    fontFamily: 'inherit',
  },
  Button: { fontWeight: '500' },
  Table: { thColor: '#f8f9fc', thTextColor: '#646b7e', fontSizeMedium: '13px' },
}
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
  <NConfigProvider abstract preflight-style-disabled :locale="zhCN" :theme-overrides="theme">
    <Platform v-if="ready" :routes="routes" />
    <div v-else-if="problem" class="center-screen" role="alert">
      <Empty title="无法连接工作台" :detail="problem"><Btn type="primary" @click="boot">重新连接</Btn></Empty>
    </div>
    <div v-else class="center-screen" role="status" aria-label="检查工作台配置">
      <LoaderCircle class="spin" color="var(--purple)" />
    </div>
  </NConfigProvider>
</template>
