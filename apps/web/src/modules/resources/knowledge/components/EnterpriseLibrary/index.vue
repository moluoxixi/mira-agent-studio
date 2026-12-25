<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { Settings2, RefreshCw, CircleAlert } from '@lucide/vue'
import { attempt } from '../../../../../composables/useUi'
import { go } from '../../../../../router/navigation'
import { refresh } from '../../../../../composables/useWorkspace'
import { state, team } from '../../../../../composables/useSession'
import { libraryPaths } from '../../api'
import { useEnterprise } from '../../../../../utils/request/session'
import Empty from '../../../../../components/Empty/index.vue'
import { canManage, products, sameBinding, type Access, type Status } from '../../enterprise'
import LibraryConnection from '../LibraryConnection/index.vue'
import LibraryContent from '../LibraryContent/index.vue'

const call = useEnterprise()
const current = ref<{ access: Access; status: Status }>()
const error = ref(''),
  loading = ref(false),
  manage = ref(false)
const enterprise = computed(() => state.value.enterprise)
const status = computed(() => current.value?.status)
const editable = computed(
  () =>
    !!current.value &&
    (!state.value.authorization || state.value.authorization.actions.includes('platform.edit')) &&
    canManage(current.value.access, current.value.status),
)
const busy = computed(() => (loading.value ? '正在读取知识库状态，请等待完成' : ''))
let generation = 0
let timer: number | undefined

function clear() {
  ++generation
  manage.value = false
  current.value = undefined
  loading.value = false
}
async function load(background = false) {
  if (!enterprise.value?.enabled || loading.value || document.hidden) return
  const key = ++generation
  if (!background) loading.value = true
  try {
    const [access, latest] = await Promise.all([call<Access>('session'), call<Status>(libraryPaths.status)])
    if (key !== generation) return
    const old = current.value
    if (
      !old ||
      old.access.read !== access.read ||
      old.access.admin !== access.admin ||
      !sameBinding(old.status, latest)
    ) {
      manage.value = false
      current.value = { access, status: latest }
    }
    error.value = ''
  } catch (e) {
    if (key !== generation) return
    clear()
    error.value = e instanceof Error ? e.message : '连接中断，请稍后重试。'
  } finally {
    if (key === generation) loading.value = false
  }
}
function reload() {
  clear()
  error.value = ''
  void load()
}
function connectionChanged() {
  void attempt(() => refresh(team.value.id))
  reload()
}
function visibility() {
  if (document.hidden) clear()
  else void load()
}
onMounted(() => {
  void load()
  timer = window.setInterval(() => {
    if (current.value || (error.value && navigator.onLine)) void load(true)
  }, 15000)
  document.addEventListener('visibilitychange', visibility)
  window.addEventListener('offline', visibilityOffline)
  window.addEventListener('online', reload)
})
function visibilityOffline() {
  clear()
  error.value = '网络连接已断开，请恢复连接后刷新。'
}
onBeforeUnmount(() => {
  clear()
  window.clearInterval(timer)
  document.removeEventListener('visibilitychange', visibility)
  window.removeEventListener('offline', visibilityOffline)
  window.removeEventListener('online', reload)
})
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>知识库</h1>
      <p>{{ enterprise?.enabled ? enterprise.label + ' · ' : '' }}{{ team.name }}</p>
    </div>
    <div v-if="enterprise?.enabled" class="row wrap">
      <Btn class="secondary" :why="busy" @click="reload"><RefreshCw />刷新</Btn>
      <button
        v-if="editable && status && status.state !== 'unbound'"
        class="secondary"
        @click="manage = true"
      >
        <Settings2 />管理连接
      </button>
    </div>
  </header>
  <Empty
    v-if="!enterprise?.enabled"
    title="当前团队尚未获授权"
    detail="请联系管理员核对你的企业账号和团队授权。"
  />
  <p v-else-if="error" class="info warn" role="alert">{{ error }}</p>
  <p v-else-if="!current || !status" role="status" class="info">正在核对知识库权限…</p>
  <template v-else>
    <div v-if="status.state !== 'unbound'" class="source-strip">
      <span class="status-dot" :class="{ online: status.state === 'ready' }"></span>
      <strong>{{ status.title || status.sourceId }}</strong>
      <span>{{ products[status.provider] }}</span>
      <span class="separator" aria-hidden="true"></span>
      <span>{{
        status.state === 'ready' ? '已启用' : status.state === 'blocked' ? '连接待核对' : '已停用'
      }}</span>
      <button
        v-if="!state.authorization && current.access.admin && status.state === 'ready'"
        class="text-btn push"
        @click="go('business/outbound')"
      >
        外发授权
      </button>
    </div>
    <LibraryContent
      v-if="status.state === 'ready' && current.access.read && status.canSearch !== false"
      :status="status"
      :key="status.bindingId + '/' + status.revision"
      @refresh="reload"
    />
    <Empty
      v-else-if="status.state === 'ready'"
      title="当前账号没有读取权限"
      detail="请联系企业管理员核对知识库读取授权。"
    />
    <Empty
      v-else-if="status.state === 'unbound' && !editable"
      title="企业还未接入知识库"
      detail="接入并获得授权后，即可在这里检索企业资料。"
    />
    <section class="web-card stack" v-else-if="status.state !== 'unbound'">
      <div class="row">
        <CircleAlert :size="18" /><strong>{{
          status.state === 'offline' ? '知识库已停用' : '暂时无法检索'
        }}</strong>
      </div>
      <p>
        {{ editable ? '请核对原有连接的权限与可用性，验证后恢复。' : '请联系归属团队的管理员恢复连接。' }}
      </p>
      <div v-if="editable"><button class="primary" @click="manage = true">核对连接</button></div>
    </section>
    <LibraryConnection
      v-if="editable && (manage || status.state === 'unbound')"
      :status="status"
      @close="manage = false"
      @refresh="connectionChanged"
    />
  </template>
</template>
<style scoped>
.source-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px;
  color: var(--soft);
  font-size: 13px;
  margin: -4px 0 19px;
}
.source-strip strong {
  font-size: 15px;
  color: var(--text);
  overflow-wrap: anywhere;
}
.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #d29325;
}
.status-dot.online {
  background: #179766;
}
.separator {
  height: 12px;
  width: 1px;
  background: var(--line);
}
</style>
