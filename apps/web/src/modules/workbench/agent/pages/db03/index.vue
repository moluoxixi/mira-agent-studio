<script setup lang="ts">
import { NInput, NModal } from 'naive-ui'
import { computed, onMounted, onScopeDispose, ref } from 'vue'
import { ArrowUpRight, Bot, MessagesSquare, Plus, RefreshCw, X } from '@lucide/vue'
import type { AgentPath } from '@mira/contracts/platform'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { can, principal } from '../../../../../utils/request/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { current, go, leave } from '../../../../../router/navigation'
import { SessionDetail } from '../../../chat/ui'
import { toolLabel } from '../../../tasks/public'
import { availableAgents, resolveRoute } from '../../client'
import { clearDialog, start, turnId } from '../../dialog'
import { agentTabs } from '../../permission'
import { choiceTag, payerLabel } from '../../sharing'
import DraftEditor from '../../components/DraftEditor/index.vue'
import SharingBoard from '../../components/SharingBoard/index.vue'
import DraftList from '../../components/DraftList/index.vue'
import Checks from '../../components/Checks/index.vue'

const { busy, error, run } = useOperation()
const items = ref<AgentPath[]>([])
const query = ref('')
const paths = computed(() =>
  items.value.filter((row) =>
    [row.title, row.agentId, row.target].some((v) => v.includes(query.value.trim())),
  ),
)
const tabs = agentTabs(can, principal.value?.space ?? null)
const section = current.value.split('/')[1] ?? tabs[0]?.key
const allowed = tabs.find((tab) => tab.key === section)
const groups = [...new Set(tabs.map((tab) => tab.group))]
const editing = ['new', 'edit'].includes(section) && can('agents.save') && !!principal.value?.space
const controller = new AbortController()
onScopeDispose(() => {
  controller.abort()
  if (!turnId.value) clearDialog()
})
const entry = computed(() => (turnId.value ? { jobId: turnId.value } : start.value))
function begin(path: AgentPath, automatic = false) {
  if (controller.signal.aborted || !can('jobs.submit') || !can('agents.available')) return
  start.value = {
    agentId: path.agentId,
    basisId: path.basisId,
    ...(automatic ? { reference: choiceTag(path) } : {}),
  }
}
function openTurn(jobId?: string) {
  if (start.value && leave()) turnId.value = jobId
}
function closeDialog() {
  if (leave()) clearDialog()
}
function choose(agentId: string) {
  return run(async () => {
    begin(await resolveRoute(agentId, controller.signal), true)
  })
}
function load() {
  return run(async () => {
    items.value = []
    if (can('agents.available')) items.value = await availableAgents(false, controller.signal)
  })
}
onMounted(() => {
  if (section === 'available') load()
})
</script>
<template>
  <DraftEditor v-if="editing" />
  <div v-else class="p-page">
    <header class="p-heading">
      <div>
        <h1>Agent 中心</h1>
        <p v-if="allowed">{{ allowed.intro }}</p>
      </div>
      <div class="p-row">
        <Btn v-if="section === 'available'" :why="busy && '正在更新，请稍候'" @click="load"
          ><RefreshCw />刷新</Btn
        >
        <Btn v-if="can('agents.save') && principal?.space" type="primary" @click="go('agents/new')"
          ><Plus />创建助手</Btn
        >
      </div>
    </header>
    <div v-if="tabs.length" class="sections">
      <nav v-for="group in groups" :key="group" class="p-tabs" :aria-label="group">
        <span class="p-muted">{{ group }}</span>
        <Btn
          text
          v-for="tab in tabs.filter((item) => item.group === group)"
          :key="tab.key"
          :aria-pressed="section === tab.key"
          @click="go('agents/' + tab.key)"
        >
          {{ tab.label }}
        </Btn>
      </nav>
      <label class="p-field">
        切换栏目
        <BaseSelect
          :value="section"
          :options="tabs.map((tab) => ({ value: tab.key, label: tab.group + ' · ' + tab.label }))"
          @update:value="go('agents/' + $event)"
        />
      </label>
    </div>
    <p v-if="!allowed" class="p-panel p-muted" role="status">
      当前账号或空间无法访问此页，请选择可用的栏目。
    </p>
    <Checks v-if="allowed && section === 'checks'" />
    <SharingBoard
      v-if="
        allowed &&
        (section === 'grants' ||
          section === 'sponsors' ||
          section === 'bindings' ||
          section === 'deployments')
      "
      :tab="section"
    />
    <DraftList
      v-if="['drafts', 'versions'].includes(section) && can('agents.list') && principal?.space"
      :versions="section === 'versions'"
    />
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <div v-if="allowed && section === 'available'" class="p-stack">
      <label class="p-field"
        >搜索可用助手<NInput
          v-model:value="query"
          placeholder="按名称、编号或授权对象搜索"
          :input-props="{ type: 'search' }"
      /></label>
      <div v-if="paths.length" class="p-grid">
        <article v-for="path in paths" :key="path.basisId" class="p-panel p-stack">
          <div class="p-between">
            <h2 class="p-row"><Bot />{{ path.title }}</h2>
            <span class="p-badge">版本 {{ path.version }}</span>
          </div>
          <p>
            {{
              path.tools?.length
                ? path.tools.map((t) => toolLabel(t.name) + ' · ' + t.serviceId + ' v' + t.version).join('、')
                : '文字对话'
            }}
          </p>
          <div class="p-row">
            <span v-if="path.fields.includes('knowledge')" class="p-badge">知识引用</span>
            <span v-if="path.fields.includes('files')" class="p-badge">附件</span>
            <span v-if="path.fields.includes('deliver')" class="p-badge">指定收件人</span>
          </div>
          <p class="p-muted">
            {{ path.targetKind === 'space' ? '空间' : '个人' }}授权 · {{ path.target }} ·
            {{ payerLabel(path) }}
          </p>
          <small>有效期至 {{ new Date(path.expiresMs).toLocaleString('zh-CN') }}</small>
          <div class="p-actions">
            <Btn
              v-if="
                can('agents.resolveRoute') &&
                can('jobs.submit') &&
                items.filter((row) => row.agentId === path.agentId).length > 1
              "
              :why="busy && '正在核对授权，请稍候'"
              @click="choose(path.agentId)"
              >按试点与默认选择</Btn
            >
            <Btn
              v-if="can('jobs.submit')"
              type="primary"
              :why="busy && '正在核对授权，请稍候'"
              @click="begin(path)"
              ><MessagesSquare />开始对话</Btn
            >
          </div>
        </article>
      </div>
      <p v-else-if="!busy && !error" class="p-panel p-muted">
        {{ query ? '没有匹配的助手。' : '当前没有可用版本，请确认授权对象和生效时间。' }}
      </p>
      <NModal :show="!!entry" @update:show="!$event && closeDialog()">
        <div class="platform-workbench dialog" role="dialog" aria-modal="true" aria-label="助手对话">
          <header class="p-between">
            <strong class="p-row"><MessagesSquare :size="18" />助手对话</strong>
            <div class="p-row">
              <Btn v-if="turnId && can('jobs.read')" text @click="go('chat/job/' + turnId)">
                在工作台打开<ArrowUpRight />
              </Btn>
              <Btn text aria-label="关闭对话" @click="closeDialog"><X /></Btn>
            </div>
          </header>
          <div v-if="entry" :key="turnId" class="dialog-body">
            <SessionDetail v-bind="entry" embedded @turn="openTurn" />
          </div>
        </div>
      </NModal>
    </div>
  </div>
</template>

<style scoped>
.dialog {
  display: flex;
  flex-direction: column;
  width: min(910px, 100vw - 28px);
  max-height: min(900px, 100dvh - 32px);
  background: white;
  border-radius: 20px;
  box-shadow: 0 20px 80px #171a2a30;
  --pad: clamp(15px, 3vw, 25px);
}
.dialog > header {
  padding: 15px var(--pad);
  border-bottom: 1px solid var(--line);
}
.dialog-body {
  overflow: auto;
  overscroll-behavior: contain;
  padding: var(--pad);
}
.sections {
  container-type: inline-size;
}
.sections nav {
  align-items: center;
  flex-wrap: wrap;
}
.sections label {
  display: none;
}
@container (max-width: 640px) {
  .sections nav {
    display: none;
  }
  .sections label {
    display: flex;
  }
}
</style>
