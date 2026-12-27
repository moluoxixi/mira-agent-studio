<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Bot, MessagesSquare, Plus, RefreshCw } from '@lucide/vue'
import type { AgentPath } from '@mira/contracts/platform'
import { can, principal } from '../../../../../utils/request/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { current, go } from '../../../../../router/navigation'
import { toolLabel } from '../../../tasks/public'
import { availableAgents, resolveRoute } from '../../client'
import { choiceTag, payerLabel } from '../../sharing'
import DraftEditor from '../../components/DraftEditor/index.vue'
import SharingBoard from '../../components/SharingBoard/index.vue'
import DraftList from '../../components/DraftList/index.vue'

const { busy, error, run } = useOperation()
const items = ref<AgentPath[]>([])
const query = ref('')
const paths = computed(() =>
  items.value.filter((row) =>
    [row.title, row.agentId, row.target].some((v) => v.includes(query.value.trim())),
  ),
)
const tabs = [
  { key: 'available', label: '可用助手', show: can('agents.available') },
  { key: 'drafts', label: '我的草稿', show: can('agents.list') && principal.value?.space },
  { key: 'versions', label: '发布版本', show: can('agents.list') && principal.value?.space },
  { key: 'grants', label: '对外授权', show: can('grants.list') && principal.value?.space },
  { key: 'sponsors', label: '空间代付', show: can('grants.sponsors') && principal.value?.space },
  { key: 'bindings', label: '接收管理', show: can('bindings.list') },
  { key: 'deployments', label: '投放管理', show: can('deployments.list') },
].filter((item) => item.show)
const section = current.value.split('/')[1] ?? tabs[0]?.key
const allowed = tabs.some((tab) => tab.key === section)
const editing = ['new', 'edit'].includes(section) && can('agents.save') && !!principal.value?.space
function choose(agentId: string) {
  return run(async () => {
    const selection = await resolveRoute(agentId)
    go('chat/' + agentId + '/' + selection.basisId + '/' + choiceTag(selection))
  })
}
function load() {
  return run(async () => {
    items.value = []
    if (can('agents.available')) items.value = await availableAgents()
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
        <p>选择本次对话使用的助手版本和授权。后续追问沿用同一版本。</p>
      </div>
      <div class="p-row">
        <Btn v-if="section === 'available'" class="secondary" :why="busy && '正在更新，请稍候'" @click="load"
          ><RefreshCw />刷新</Btn
        >
        <Btn v-if="can('agents.save') && principal?.space" class="primary" @click="go('agents/new')"
          ><Plus />创建助手</Btn
        >
      </div>
    </header>
    <nav class="p-tabs" aria-label="助手管理">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        :aria-pressed="section === tab.key"
        @click="go('agents/' + tab.key)"
      >
        {{ tab.label }}
      </button>
    </nav>
    <p v-if="!allowed" class="p-panel p-muted" role="status">
      当前账号或空间无法访问此页，请选择可用的栏目。
    </p>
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
        >搜索可用助手<input v-model="query" type="search" placeholder="按名称、编号或授权对象搜索"
      /></label>
      <div v-if="paths.length" class="p-grid">
        <article v-for="path in paths" :key="path.basisId" class="p-panel p-stack">
          <div class="p-between">
            <h2 class="p-row"><Bot />{{ path.title }}</h2>
            <span class="p-badge">版本 {{ path.version }}</span>
          </div>
          <p>{{ path.tools?.length ? path.tools.map(toolLabel).join('、') : '文字对话' }}</p>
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
              class="secondary"
              @click="choose(path.agentId)"
              >按试点与默认选择</Btn
            >
            <Btn
              v-if="can('jobs.submit')"
              class="primary"
              @click="go('chat/' + path.agentId + '/' + path.basisId)"
              ><MessagesSquare />开始对话</Btn
            >
          </div>
        </article>
      </div>
      <p v-else-if="!busy && !error" class="p-panel p-muted">
        {{ query ? '没有匹配的助手。' : '当前没有可用版本，请确认授权对象和生效时间。' }}
      </p>
    </div>
  </div>
</template>
