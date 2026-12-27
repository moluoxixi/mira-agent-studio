<script setup lang="ts">
import { computed, onMounted, ref, watchEffect } from 'vue'
import { LoaderCircle } from '@lucide/vue'
import { data, gate, state, team } from './composables/useSession'
import { ui } from './composables/useUi'
import { init } from './composables/useWorkspace'
import { edit, admin } from './permissions/access'
import { active, current, page, go } from './router/navigation'
import { lazyView } from './router/lazyView'
import { createRoutes, type PlatformRoute, type Route } from './router/routes'
import { detectPlatform, explain } from './utils/request/platform'
import { ImpactDialog } from './modules/management/governance/ui'
import Access from './modules/settings/access/index.vue'
import Dialogs from './layouts/Workbench/Dialogs.vue'
import Workbench from './layouts/Workbench/index.vue'
import Empty from './components/Empty/index.vue'
import Note from './components/Note/index.vue'

const { routes, platform } = defineProps<{ routes: Route[]; platform: PlatformRoute[] }>()
const Platform = lazyView(() => import('./layouts/Workbench/Platform.vue'))
const mode = ref<'legacy' | 'DB03'>()
const problem = ref('')
const { resolve, navigation } = createRoutes(routes)
const views = new Map(routes.map((route) => [route, lazyView(route.load)]))
const context = computed(() => ({
  state: state.value,
  path: current.value,
  edit: edit.value,
  admin: admin.value,
  active: active.value,
}))
const route = computed(() => data.value && resolve(context.value))
const view = computed(() => route.value && views.get(route.value))
const nav = computed(() => navigation(context.value))
const access = computed(() => data.value?.authorization)

watchEffect(() => {
  if (!data.value) {
    document.title = 'Mira Studio'
    return
  }
  const label = nav.value.flatMap((group) => group.items).find((item) => item.key === page.value)?.label
  document.title = (label || route.value?.title || active.value?.draft.name || '工作空间') + ' · Mira Studio'
})
async function boot() {
  problem.value = ''
  try {
    mode.value = await detectPlatform()
    if (mode.value === 'legacy') await init()
  } catch (error) {
    problem.value = explain(error)
  }
}
onMounted(boot)
function returnHome() {
  go('home', true)
  init()
}
</script>
<template>
  <Platform v-if="mode === 'DB03'" :routes="platform" />
  <div v-else-if="problem" class="center-screen">
    <Empty title="无法连接工作台" :detail="problem"><Btn class="primary" @click="boot">重新连接</Btn></Empty>
  </div>
  <div v-else-if="ui.fatal" class="center-screen">
    <Empty title="工作空间暂时无法打开" :detail="ui.fatal"
      ><button class="primary" @click="returnHome">返回工作空间</button></Empty
    >
  </div>
  <Access v-else-if="gate" :key="gate" />
  <div v-else-if="!data" class="center-screen"><LoaderCircle class="spin" color="var(--purple)" /></div>
  <template v-else>
    <component v-if="route?.fullscreen" :is="view" :key="team.id + ui.editorKey" />
    <Workbench v-else :nav="nav" :nav-key="route?.activeMenu || page">
      <component v-if="view" :is="view" />
      <Empty v-else-if="access" title="页面不可用" detail="请核对应用和业务空间权限。">
        <button class="primary" @click="go('home')">返回首页</button>
      </Empty>
      <Empty v-else title="页面不可用" detail="请确认你拥有访问权限，或检查 Agent 是否已下架。"
        ><button class="primary" @click="go('agents')">返回 Agent 中心</button></Empty
      >
    </Workbench>
    <ImpactDialog v-if="!access" />
    <Dialogs v-if="ui.dialog" :key="ui.dialog" />
  </template>
  <Note v-if="mode === 'legacy' && !ui.dialog && !ui.modalCount && (!data || !route?.fullscreen)" />
</template>
