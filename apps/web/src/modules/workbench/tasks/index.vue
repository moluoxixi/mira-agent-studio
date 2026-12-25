<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { Plus, Search, RefreshCw, ArrowUpRight } from '@lucide/vue'
import { jobLabel, type WorkSummary } from '@mira/domain/web'
import { go, current } from '../../../router/navigation'
import { publish } from '../../../permissions/access'
import { state } from '../../../composables/useSession'
import Empty from '../../../components/Empty/index.vue'
import { InboxTarget } from '../inbox/ui'
import { useInboxTarget } from '../inbox/public'
import { useWork } from './composables/useWork'
import { useTaskDetail } from './composables/useTaskDetail'
import { taskStatus, taskGroup } from './presentation'
import TaskList from './components/TaskList/index.vue'
import TaskDialog from './components/TaskDialog/index.vue'

const [, route, id] = current.value.split('/')
const approval = route === 'review'
const inbox = useInboxTarget(approval || route === 'item' ? id : '')
const { target, missing, deny } = inbox
const key = ref('')
const tab = ref(approval ? '待我审批' : '全部'),
  q = ref(''),
  source = ref(''),
  status = ref('')
const work = useWork(
  '',
  undefined,
  computed(() => (tab.value === '待我审批' ? '' : key.value)),
)
const { view, ready, error, busy, load } = work
const detail = useTaskDetail(work, tab, key, inbox)
const { open, picked } = detail
const tabs = computed(() => [
  '全部',
  '进行中',
  '待处理',
  '已结束',
  ...(publish.value || view.value.approvals.length || tab.value === '待我审批' ? ['待我审批'] : []),
])

const groups = computed(() => {
  const result: Record<string, WorkSummary[]> = {
    全部: view.value.jobs,
    进行中: [],
    待处理: [],
    已结束: [],
    待我审批: view.value.approvals,
  }
  for (const item of view.value.jobs) result[taskGroup(item)].push(item)
  return result
})
const group = (key: string) => groups.value[key] || []
const totals = computed(() => {
  const jobs = view.value.jobs
  const scheduled = jobs.filter((j) => j.status === 'scheduled').length
  return {
    scheduled,
    active: group('进行中').length - scheduled,
    done: group('已结束').filter((j) => j.status === 'done').length,
  }
})
const filtered = computed(() => !!(q.value.trim() || source.value || status.value))
function clearFilters() {
  q.value = source.value = status.value = ''
}
// Keep an active filter available when a live update removes its last match.
const statusOptions = computed(() =>
  Array.from(new Set([...Object.values(jobLabel), ...view.value.jobs.map(taskStatus), status.value])).filter(
    Boolean,
  ),
)
const conversationTitles = computed(
  () => new Map((view.value.conversations || []).map((c) => [c.id, c.title])),
)
function originalTitle(job: WorkSummary) {
  return tab.value === '待我审批' || job.withheld ? '' : conversationTitles.value.get(job.session) || ''
}
const items = computed(() =>
  group(tab.value).filter(
    (j) =>
      (!source.value || source.value === j.via) &&
      (!status.value || status.value === taskStatus(j)) &&
      [j.name, j.id, j.title, j.by, originalTitle(j)]
        .join(' ')
        .toLowerCase()
        .includes(q.value.trim().toLowerCase()),
  ),
)
watch([ready, view, error], () => {
  if (!target.value || !ready.value || busy.value) return
  const item = (approval ? view.value.approvals : view.value.jobs).find((j) => j.id === target.value)
  if (!item || item.withheld || error.value) return deny()
  if (!key.value) open(item)
})
watch(
  () => state.value.stamp,
  () => {
    if (target.value && !busy.value) void load()
  },
)
function choose(t: string) {
  tab.value = t
  clearFilters()
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>任务中心</h1>
      <p v-if="ready && view.jobs.length">
        运行与排队 {{ totals.active }} · 已定时 {{ totals.scheduled }} · 已完成 {{ totals.done }}
      </p>
      <p v-else>跟进任务进度，处理审批和需要核对的结果。</p>
    </div>
    <div class="row wrap">
      <button class="secondary" @click="go('staff')">员工事项</button
      ><button class="primary" @click="go('chat')"><Plus />新建任务</button>
    </div>
  </header>
  <InboxTarget v-if="missing" list="tasks" label="查看任务列表" />
  <p v-else-if="target && !ready" class="hint" role="status">正在核对任务权限…</p>
  <div v-else class="stack">
    <div class="task-toolbar">
      <div class="tabs slim task-tabs" aria-label="任务分类">
        <button
          v-for="t in tabs"
          :key="t"
          :class="{ active: tab === t }"
          :aria-pressed="tab === t"
          @click="choose(t)"
        >
          {{ t }}<span>{{ group(t).length }}</span>
        </button>
      </div>
      <div class="filter-set">
        <div class="row task-search">
          <label class="search"
            ><Search /><input v-model="q" aria-label="搜索任务" placeholder="搜索任务、对话、Agent 或编号"
          /></label>
          <Btn class="ico" tip="刷新" @click="load"><RefreshCw /></Btn>
        </div>
        <select v-if="tab !== '待我审批'" aria-label="状态" v-model="status">
          <option value="">全部状态</option>
          <option v-for="label in statusOptions" :key="label" :value="label">{{ label }}</option>
        </select>
        <select v-model="source" aria-label="来源">
          <option value="">全部来源</option>
          <option value="web">Web 对话</option>
          <option value="a2a">A2A 调用</option>
          <option v-if="tab === '待我审批'" value="staff">数字员工</option>
        </select>
        <span class="hint" v-if="filtered" role="status">找到 {{ items.length }} 项</span>
        <button v-if="filtered" class="text-btn" @click="clearFilters">清空筛选</button>
      </div>
    </div>
    <p v-if="error" class="info warn">{{ error }}</p>
    <TaskList
      v-if="items.length"
      :items="items"
      :review="tab === '待我审批'"
      :filter-key="JSON.stringify([tab, q, status, source])"
      @open="open"
    />
    <Empty
      v-else-if="ready && !error && filtered"
      title="没有匹配的任务"
      detail="试试其他关键词，或清空筛选查看当前分类。"
    />
    <Empty
      v-else-if="ready && !error && tab === '待我审批'"
      title="暂无待审批任务"
      detail="需要你审批的申请会显示在这里。"
    />
    <Empty
      v-else-if="ready && !error"
      title="暂无符合条件的任务"
      detail="在对话工作台发送消息即可创建任务。点击输入框下方的日历图标可安排执行时间。"
      ><button class="secondary" @click="go('chat')">前往工作台<ArrowUpRight /></button
    ></Empty>
  </div>
  <TaskDialog v-if="picked" :detail="detail" :conversation-title="originalTitle(picked)" />
</template>
<style scoped>
.task-toolbar {
  display: grid;
  min-width: 0;
  gap: 16px;
}
.task-tabs {
  border-bottom: 1px solid var(--line);
}
.task-search {
  order: 2;
  margin-left: auto;
  min-width: 0;
}
.task-search .search {
  width: clamp(225px, 25vw, 360px);
}
.filter-set select {
  max-width: 180px;
  font-size: 13px;
}
@media (max-width: 840px) {
  .task-search {
    flex: 1;
    min-width: min(235px, 100%);
  }
  .task-search .search {
    flex: 1;
    width: auto;
    min-width: 0;
  }
}
@media (max-width: 600px) {
  .web-header.page-head {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 8px;
    align-items: center;
  }
  .web-header > div:first-child {
    display: contents;
  }
  .web-header p {
    grid-column: 1 / -1;
    grid-row: 2;
    margin: 0;
  }
  .web-header .row {
    gap: 6px;
  }
  .web-header .row button {
    padding-inline: 9px;
    min-height: 35px;
    font-size: 12px;
  }
  .task-toolbar {
    gap: 12px;
  }
  .task-search {
    order: -1;
    flex: 1 0 100%;
  }
  .task-tabs {
    width: 100%;
    justify-content: space-between;
    gap: 4px;
  }
  .task-tabs button {
    flex: 1 0 auto;
    flex-direction: column;
    height: 51px;
    gap: 3px;
  }
  .filter-set {
    gap: 9px;
  }
  .filter-set select {
    max-width: 48%;
    height: 36px;
  }
}
</style>
