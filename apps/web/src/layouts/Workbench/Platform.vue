<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { ChevronRight, ChevronsUpDown, LoaderCircle, LogOut, Menu, RefreshCw, Search, X } from '@lucide/vue'
import Empty from '../../components/Empty/index.vue'
import { EnterpriseLogin } from '../../modules/settings/access/ui'
import {
  beginEnterpriseLogin,
  enterpriseChoices,
  leaveEnterprise,
  spaceOptions,
} from '../../modules/settings/access/public'
import {
  can,
  clearPrincipal,
  explain,
  PlatformError,
  principal,
  refreshPrincipal,
  switchSpace,
} from '../../utils/request/platform'
import { type PlatformRoute, platformRoutes } from '../../router/routes'
import { current, go, leave, requestedSpace, resetNavigation } from '../../router/navigation'
import { lazyView } from '../../router/lazyView'
import { ui } from '../../composables/useUi'

const { routes } = defineProps<{ routes: PlatformRoute[] }>()
const pages = platformRoutes(routes)
const views = new Map(routes.map((route) => [route.key, lazyView(route.load)]))
const page = computed(() => principal.value && pages.resolve(current.value, can, principal.value.space))
const view = computed(() => page.value && views.get(page.value.key))
const navigation = computed(() => pages.navigation(can, principal.value?.space ?? null))
const companies = computed(enterpriseChoices)
const query = ref('')
const filtered = computed(() =>
  navigation.value
    .map((group) => ({
      ...group,
      items: group.items.filter((item) =>
        (group.title + item.label).toLowerCase().includes(query.value.trim().toLowerCase()),
      ),
    }))
    .filter((group) => group.items.length),
)
const drawer = ref(false)
const account = ref<HTMLDetailsElement>()
const main = ref<HTMLElement>()
const brand = ref<HTMLButtonElement>()
const menuTrigger = ref<HTMLButtonElement>()
const search = ref<HTMLInputElement>()
const spaces = ref<Awaited<ReturnType<typeof spaceOptions>>>([])
const loading = ref(true)
const problem = ref('')
const signingOut = ref(false)
const exit = ref<Awaited<ReturnType<typeof leaveEnterprise>>>()
const notice = ref('')
const epoch = ref(0)
let tick: number
let attempt = 0

watch(
  principal,
  (value, previous) => {
    epoch.value++
    if (previous && previous.space !== value?.space) resetNavigation(value?.space)
    if (!value) drawer.value = false
    ui.dirty = false
    query.value = ''
    spaces.value = []
    if (value)
      void spaceOptions()
        .then((items) => {
          if (principal.value === value) spaces.value = items
        })
        .catch((error) => {
          if (principal.value === value) notice.value = explain(error)
        })
  },
  { flush: 'sync' },
)

async function sync(show = false) {
  const request = ++attempt
  if (show) loading.value = true
  try {
    await refreshPrincipal(principal.value ? principal.value.space : requestedSpace())
    if (request === attempt) problem.value = ''
  } catch (error) {
    if (request !== attempt || (error instanceof PlatformError && error.code === 'STALE_SCOPE')) return
    if (error instanceof PlatformError && error.status === 401 && error.code === 'UNAUTHENTICATED') {
      if (principal.value) clearPrincipal()
      problem.value = ''
    } else {
      problem.value = explain(error)
      if (error instanceof PlatformError && error.status === 403) {
        if (!principal.value && requestedSpace() !== undefined) resetNavigation()
        clearPrincipal()
      }
    }
  } finally {
    if (request === attempt) loading.value = false
  }
}
function restore() {
  if (document.visibilityState === 'visible' && principal.value && !loading.value && !signingOut.value)
    void sync()
}
function closeMenu() {
  if (drawer.value) {
    drawer.value = false
    void nextTick(() => menuTrigger.value?.focus())
  } else if (account.value?.open) account.value.querySelector('summary')?.focus()
  if (account.value) account.value.open = false
}
function cycleMenu(event: KeyboardEvent) {
  if (!drawer.value || !account.value) return
  const first = brand.value
  const last = account.value.querySelector<HTMLElement>(account.value.open ? 'button:last-child' : 'summary')
  if (event.target !== (event.shiftKey ? first : last)) return
  event.preventDefault()
  const destination = event.shiftKey ? last : first
  destination?.focus()
}
function resizeMenu() {
  if (drawer.value && !menuTrigger.value?.getBoundingClientRect().width) drawer.value = false
}
function choosePage(key: string) {
  closeMenu()
  go(key)
}
async function openMenu() {
  drawer.value = true
  await nextTick()
  search.value?.focus()
}
async function selectSpace(event: Event) {
  const select = event.target as HTMLSelectElement
  const next = select.value || null
  select.value = principal.value?.space ?? ''
  if (!leave()) return
  notice.value = ''
  try {
    await switchSpace(next)
    closeMenu()
  } catch (error) {
    if (error instanceof PlatformError && error.code === 'STALE_SCOPE') return
    notice.value = explain(error)
  }
}
function changeCompany(tenant: string) {
  return companies.value.includes(tenant) ? signOut(false, tenant) : undefined
}
async function signOut(all: boolean, tenant?: string) {
  if (signingOut.value || !leave()) return
  closeMenu()
  ++attempt
  signingOut.value = true
  try {
    if (tenant) {
      const url = await beginEnterpriseLogin(tenant, 'home', true)
      window.location.assign(url)
    } else {
      exit.value = await leaveEnterprise(all)
    }
  } catch (error) {
    problem.value =
      (tenant ? '未能确认企业切换，请重新检查登录状态。' : '未确认退出结果，企业单点登录可能仍有效。') +
      explain(error)
  } finally {
    signingOut.value = false
    loading.value = false
  }
}

watch(current, async () => {
  closeMenu()
  query.value = ''
  notice.value = ''
  if (principal.value) await sync(true)
  await nextTick()
  main.value?.focus({ preventScroll: true })
  main.value?.scrollTo(0, 0)
})
watch(
  [page, principal],
  () => {
    document.title = (page.value?.label ?? '企业工作台') + ' · Mira Studio'
  },
  { immediate: true },
)
onMounted(() => {
  void sync(true)
  window.addEventListener('resize', resizeMenu)
  document.addEventListener('visibilitychange', restore)
  tick = window.setInterval(restore, 20000)
})
onUnmounted(() => {
  window.removeEventListener('resize', resizeMenu)
  document.removeEventListener('visibilitychange', restore)
  window.clearInterval(tick)
})
</script>

<template>
  <div v-if="problem" class="center-screen" role="alert">
    <Empty title="暂时无法确认工作空间" :detail="problem">
      <Btn class="primary" @click="sync(true)"><RefreshCw :size="16" />重新检查</Btn>
    </Empty>
  </div>
  <div v-else-if="signingOut" class="center-screen" role="status">正在退出工作台…</div>
  <div v-else-if="loading && !principal" class="center-screen" role="status" aria-label="检查登录状态">
    <LoaderCircle class="spin" color="var(--purple)" />
  </div>
  <div v-else-if="!principal" class="platform-workbench"><EnterpriseLogin :exit="exit" /></div>
  <div v-else class="platform-workbench p-shell" @keydown.esc="closeMenu">
    <button v-if="drawer" class="p-scrim" tabindex="-1" aria-label="关闭导航" @click="closeMenu"></button>
    <div
      id="workspace-menu"
      class="p-rail"
      :class="{ open: drawer }"
      :role="drawer ? 'dialog' : 'complementary'"
      :aria-modal="drawer || undefined"
      aria-label="工作台导航"
      @keydown.tab="cycleMenu"
    >
      <div class="p-between">
        <button ref="brand" class="brand" @click="choosePage('home')">
          <img src="/mira.svg" alt="" /><span>Mira <b>Studio</b></span>
        </button>
        <button class="ico p-mobile" aria-label="收起菜单" @click="closeMenu"><X /></button>
      </div>
      <label class="p-space">
        <span>业务空间</span>
        <select :value="principal.space ?? ''" @change="selectSpace">
          <option value="">个人空间</option>
          <option
            v-if="principal.space && !spaces.some((item) => item.spaceId === principal?.space)"
            :value="principal.space"
          >
            {{ principal.space }}
          </option>
          <option v-for="item in spaces" :key="item.spaceId" :value="item.spaceId">{{ item.name }}</option>
        </select>
      </label>
      <label v-if="navigation.length > 2 || drawer" class="p-find">
        <Search :size="16" /><input
          ref="search"
          v-model="query"
          type="search"
          aria-label="查找功能"
          placeholder="查找功能"
        />
      </label>
      <nav class="p-menu" aria-label="业务功能">
        <section v-for="group in filtered" :key="group.title">
          <h2>{{ group.title }}</h2>
          <button
            v-for="item in group.items"
            :key="item.key"
            :aria-current="page?.key === item.key ? 'page' : undefined"
            @click="choosePage(item.key)"
          >
            <component :is="item.icon" :size="17" />{{ item.label }}
          </button>
        </section>
        <p v-if="!filtered.length" class="p-muted">没有匹配的功能</p>
      </nav>
      <details ref="account" class="p-account">
        <summary>
          <span class="avatar">{{ principal.actor.charAt(0).toUpperCase() }}</span>
          <span
            ><strong>{{ principal.actor }}</strong
            ><small>{{ principal.tenant }}</small></span
          >
          <ChevronsUpDown :size="16" />
        </summary>
        <div>
          <button v-for="tenant in companies" :key="tenant" @click="changeCompany(tenant)">
            切换到企业 {{ tenant }}
          </button>
          <button @click="signOut(false)"><LogOut :size="16" />退出本工作台</button>
          <button @click="signOut(true)">退出并管理企业登录</button>
        </div>
      </details>
    </div>
    <div class="p-stage" :inert="drawer">
      <header class="p-top">
        <button
          ref="menuTrigger"
          class="ico p-mobile"
          aria-label="展开导航"
          aria-controls="workspace-menu"
          :aria-expanded="drawer"
          @click="openMenu"
        >
          <Menu />
        </button>
        <span>{{ page?.group ?? '工作台' }}</span><ChevronRight :size="14" /><strong>{{
          page?.label || '页面不可用'
        }}</strong>
      </header>
      <main ref="main" tabindex="-1" class="p-main">
        <p v-if="notice" role="alert" class="p-error">{{ notice }}</p>
        <div v-if="loading" class="p-loading" role="status" aria-label="检查访问权限">
          <LoaderCircle class="spin" />
        </div>
        <component v-else-if="view" :is="view" :key="epoch + '/' + current" />
        <Empty
          v-else
          title="页面不可用"
          detail="请检查当前业务空间及功能权限。旧团队和联测地址不能用于企业工作台。"
        >
          <Btn class="primary" @click="go('home')">返回工作首页</Btn>
        </Empty>
      </main>
    </div>
  </div>
</template>
