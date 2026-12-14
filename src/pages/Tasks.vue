<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import {
  Plus,
  Search,
  RefreshCw,
  CalendarClock,
  CheckCircle2,
  Hourglass,
  CircleAlert,
  ChevronRight,
  ArrowUpRight,
  ArrowLeft,
} from '@lucide/vue'
import { pendingJob, jobLabel, type WorkSummary } from '../../shared/web'
import { progressLabel, canResumeOperation, pendingReceipt } from '../../shared/business'
import { retryBlock, type ActionSummary } from '../../shared/execution'
import { api, dateTime, go, team, current, publish, state } from '../studio'
import { dateInput, useWork, openChat } from '../web'
import Empty from '../components/Empty.vue'
import Avatar from '../components/Avatar.vue'
import JobSteps from '../components/JobSteps.vue'
import Modal from '../components/Modal.vue'
import InboxTarget, { useInboxTarget } from '../components/InboxTarget.vue'
const [, route, id] = current.value.split('/')
const approval = route === 'review'
const { target, missing, deny } = useInboxTarget(approval || route === 'item' ? id : '')
const { view, ready, error, busy, action, load } = useWork()
const tab = ref(approval ? '待我审批' : '全部'),
  q = ref(''),
  source = ref(''),
  status = ref('')
const tabs = computed(() => [
  '全部',
  '进行中',
  '待处理',
  '已结束',
  ...(publish.value || view.value.approvals.length ? ['待我审批'] : []),
])
const group = (key: string) => {
  if (key === '待我审批') return view.value.approvals
  if (key === '进行中')
    return view.value.jobs.filter((j) => ['queued', 'running', 'scheduled'].includes(j.status))
  if (key === '待处理')
    return view.value.jobs.filter(
      (j) =>
        ['approval', 'paused', 'error', 'rejected'].includes(j.status) ||
        (j.status === 'cancelled' && (pendingReceipt(j.actions) || progressLabel(j) === '待人工处理')),
    )
  if (key === '已结束')
    return view.value.jobs.filter(
      (j) =>
        ['done', 'cancelled'].includes(j.status) &&
        !pendingReceipt(j.actions) &&
        progressLabel(j) !== '待人工处理',
    )
  return view.value.jobs
}
const taskStatus = (job: WorkSummary) => progressLabel(job) || jobLabel[job.status]
// Keep an active filter available when a live update removes its last match.
const statusOptions = computed(() =>
  Array.from(new Set([...Object.values(jobLabel), ...view.value.jobs.map(taskStatus), status.value])).filter(
    Boolean,
  ),
)
const items = computed(() =>
  group(tab.value).filter(
    (j) =>
      (!source.value || source.value === j.via) &&
      (!status.value || status.value === taskStatus(j)) &&
      (j.name + ' ' + j.id + ' ' + j.title + ' ' + j.by).toLowerCase().includes(q.value.trim().toLowerCase()),
  ),
)
const key = ref(''),
  mode = ref(''),
  reason = ref(''),
  date = ref('')
const picked = computed(() => (missing.value ? undefined : group(tab.value).find((j) => j.id === key.value)))
const selected = computed(() => view.value.jobs.find((j) => j.id === key.value))
const retryWhy = computed(() => {
  const j = selected.value
  if (j?.withheld) return '资料访问权限已变化，请在获得授权后新建对话'
  return (
    retryBlock(j?.actions) ||
    (j?.operationName && !canResumeOperation(j) ? '请先核对外部操作结果，再从对话中重新发起并确认' : '')
  )
})
const application = computed(() => view.value.approvals.find((a) => a.id === key.value))
const reviewAction = computed(() => application.value?.actions?.find((a) => a.status === 'review'))
const manual = ref<ActionSummary>()
const inspecting = ref('')
const manualKey = computed(() =>
  application.value?.operationName && !reviewAction.value
    ? [team.value.id, key.value, application.value.updated].join('/')
    : undefined,
)
watch(
  manualKey,
  async (stamp) => {
    manual.value = undefined
    inspecting.value = ''
    if (!stamp) return
    inspecting.value = '正在读取原始参数，请稍候'
    try {
      const result = await api<ActionSummary>('jobs', { op: 'inspect', team: team.value.id, id: key.value })
      if (stamp !== manualKey.value) return
      manual.value = result
      inspecting.value = ''
    } catch {
      if (stamp === manualKey.value) inspecting.value = '参数已不可用，请关闭弹窗并刷新任务列表'
    }
  },
  { flush: 'sync' },
)
const proposed = computed(() => reviewAction.value || manual.value)
const shown = computed(() =>
  picked.value && manual.value ? { ...picked.value, actions: [manual.value] } : picked.value,
)
const pending = computed(() => view.value.approvals.some((j) => j.id === key.value))
const canDecide = computed(() => pending.value)
const selfWhy = computed(() =>
  (picked.value?.owner === state.value.me.id || picked.value?.requestedBy === state.value.me.id) &&
  (picked.value?.via === 'staff' ||
    team.value.requireReview ||
    team.value.approveTasks ||
    picked.value?.requiredApproval ||
    !!proposed.value ||
    !!manualKey.value)
    ? '请另一位发布人或管理员处理此申请'
    : '',
)
const isBusy = computed(() => (busy.value ? '正在处理，请稍候' : ''))
function open(item: WorkSummary) {
  key.value = item.id
  mode.value = 'detail'
  reason.value = ''
  date.value = dateInput(Math.max(item.due, Date.now() + 120000))
}
function closeDetail() {
  target.value = key.value = ''
}
watch(missing, closeDetail)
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
  status.value = ''
  q.value = ''
  source.value = ''
}
async function update(op: string) {
  if (!picked.value || busy.value) return
  if (
    op === 'approve' &&
    !confirm(
      proposed.value?.kind === 'review'
        ? '已核对意见，批准继续办理？'
        : proposed.value
          ? '确认按以上参数执行这一次操作？'
          : '确认按原申请的权限运行该任务？',
    )
  )
    return
  if (
    op === 'cancel' &&
    picked.value?.operationName &&
    !confirm('已执行的外部操作不会自动撤回。继续停止吗？')
  )
    return
  if (
    await action(
      { op, id: key.value, reason: reason.value, proof: proposed.value?.proof, due: Date.parse(date.value) },
      '已处理任务',
    )
  )
    closeDetail()
  else if (target.value) await load()
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>任务中心</h1>
      <p>查看对话和协作任务的进度，管理定时执行与失败重试。</p>
    </div>
    <div class="row wrap">
      <button class="secondary" @click="go('staff')">员工事项</button
      ><button class="primary" @click="go('chat')"><Plus />新建任务</button>
    </div>
  </header>
  <InboxTarget v-if="missing" list="tasks" label="查看任务列表" />
  <p v-else-if="target && !ready" class="hint" role="status">正在核对任务权限…</p>
  <div v-else class="stack">
    <div class="web-metrics">
      <div class="web-card">
        <span><Hourglass />运行与排队</span
        ><b>{{ view.jobs.filter((j) => ['running', 'queued'].includes(j.status)).length }}</b>
      </div>
      <div class="web-card">
        <span><CalendarClock />已定时</span
        ><b>{{ view.jobs.filter((j) => j.status === 'scheduled').length }}</b>
      </div>
      <div class="web-card">
        <span><CircleAlert />待处理</span><b>{{ group('待处理').length }}</b>
      </div>
      <div class="web-card">
        <span><CheckCircle2 />已完成</span><b>{{ view.jobs.filter((j) => j.status === 'done').length }}</b>
      </div>
    </div>
    <div class="row wrap">
      <div class="tabs slim task-tabs">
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
      <div class="row wrap push">
        <label class="search"
          ><Search /><input v-model="q" aria-label="搜索任务" placeholder="搜索任务标题、Agent 或编号"
        /></label>
        <Btn class="ico" tip="刷新" @click="load"><RefreshCw /></Btn>
      </div>
    </div>
    <div class="filter-set" v-if="tab === '全部'">
      <select aria-label="状态" v-model="status">
        <option value="">全部状态</option>
        <option v-for="label in statusOptions" :key="label" :value="label">{{ label }}</option>
      </select>
      <select v-model="source" aria-label="来源">
        <option value="">全部来源</option>
        <option value="web">Web 对话</option>
        <option value="a2a">A2A 调用</option>
      </select>
    </div>
    <p v-if="error" class="info warn">{{ error }}</p>
    <div class="web-list" v-if="items.length">
      <div class="entry task" v-for="j in items" :key="j.id">
        <Avatar :icon="j.icon" :size="39" />
        <div class="grow">
          <button class="task-name" @click="open(j)">
            <strong class="ellipsis">{{ j.title }}</strong>
          </button>
          <p class="subtle ellipsis">
            {{ j.name }} · v{{ j.v }} · {{ j.by }} ·
            {{ j.via === 'a2a' ? 'A2A' : j.via === 'staff' ? '数字员工' : 'Web' }} · 第 {{ j.attempt }} 次
          </p>
        </div>
        <span class="pill" :class="j.status">{{ taskStatus(j) }}</span>
        <div class="task-date">
          <span class="hint">{{ j.due > j.created && pendingJob(j.status) ? '预定执行' : '最后更新' }}</span>
          <p>{{ dateTime(j.due > j.created && pendingJob(j.status) ? j.due : j.updated) }}</p>
        </div>
        <button class="text-btn" @click="open(j)">
          {{ tab === '待我审批' ? '处理' : '详情' }}<ChevronRight />
        </button>
      </div>
    </div>
    <Empty
      v-else-if="ready && !error"
      :title="tab === '待我审批' ? '暂无待审批任务' : '暂无符合条件的任务'"
      detail="在对话工作台发送消息即可创建任务。点击输入框下方的日历图标可安排执行时间。"
      ><button class="secondary" @click="go('chat')">前往工作台<ArrowUpRight /></button
    ></Empty>
  </div>
  <Modal v-if="picked" title="任务详情" :exit="closeDetail">
    <div class="stack">
      <div class="row">
        <Avatar :icon="picked.icon" :size="42" />
        <div class="grow">
          <h3>{{ picked.name }}</h3>
          <small>v{{ picked.v }} · {{ picked.by }}</small>
        </div>
        <span class="pill" :class="picked.status">{{ taskStatus(picked) }}</span>
      </div>
      <div class="summary-table">
        <div>
          <span>任务编号</span><code>{{ picked.id }}</code>
        </div>
        <div v-if="picked.requestedBy">
          <span>交办人</span
          >{{ team.members.find((m) => m.id === picked?.requestedBy)?.name || '成员已离开团队' }}
        </div>
        <div><span>提交时间</span>{{ dateTime(picked.created) }}</div>
        <div><span>计划执行</span>{{ picked.due > picked.created ? dateTime(picked.due) : '尽快执行' }}</div>
        <div v-if="picked.status === 'approval'">
          <span>当前审批人</span
          >{{
            team.members.find((m) => m.id === picked?.assignedReviewer)?.name ||
            (picked.assignedReviewer ? '已指派 · ' + picked.assignedReviewer.slice(-6) : '待管理员分配')
          }}<small v-if="picked.deadline"> · {{ dateTime(picked.deadline) }} 到期</small>
        </div>
        <div v-if="picked.replaces"><span>补救原单</span>{{ picked.replaces }}</div>
        <div v-if="picked.operationName"><span>MCP 操作</span>{{ picked.operationName }}</div>
        <div v-if="picked.reason"><span>申请说明</span>{{ picked.reason }}</div>
      </div>
      <p class="hint" v-if="inspecting">{{ inspecting }}</p>
      <JobSteps v-else-if="shown" :job="shown" read-only />
      <p v-if="proposed" class="hint">
        {{ proposed.kind === 'review' ? '请核对协作意见。' : '本次仅批准以上参数。' }}申请编号
        {{ proposed.id }} · 校验码 {{ proposed.proof?.slice(0, 12) }}
      </p>
      <p class="info warn" v-if="picked.error">{{ picked.error }}</p>
      <p class="info" v-if="canDecide">
        {{
          picked.via === 'staff'
            ? '数字员工按提交时的岗位或个人授权执行，审批不会增加权限。'
            : '批准后以申请人的身份执行。'
        }}{{
          proposed?.kind === 'review'
            ? '驳回后将停止后续步骤。'
            : proposed
              ? '更改参数需重新申请。'
              : '请核对申请说明和业务用途后批准。'
        }}
      </p>
      <label class="field" v-if="mode === 'reject'"
        ><span>驳回原因</span><textarea v-model="reason" rows="3" maxlength="240" />
      </label>
      <label class="field" v-else-if="mode === 'time'"
        ><span>新的执行时间</span
        ><input type="datetime-local" v-model="date" :min="dateInput(Date.now() + 60000)"
      /></label>
      <div class="row wrap" v-else-if="selected">
        <Btn
          v-for="step in selected.actions?.filter((s) => s.status === 'pending' && s.remoteId)"
          :key="step.id"
          class="secondary sm"
          :why="isBusy"
          @click="action({ op: 'verifyCancel', id: selected.id, task: step.id }, '已请求核对远端状态')"
          >核对取消状态 · {{ step.label }}</Btn
        >
        <button class="secondary sm" @click="openChat(selected.agent, selected.session)">
          查看对话与进度<ArrowUpRight />
        </button>
        <button
          class="secondary sm"
          v-if="
            !selected.withheld &&
            !selected.actions?.length &&
            ['approval', 'scheduled', 'queued'].includes(selected.status)
          "
          @click="mode = 'time'"
        >
          调整时间
        </button>
        <Btn
          class="text-btn danger-text"
          v-if="pendingJob(selected.status) || selected.status === 'paused'"
          :why="isBusy"
          @click="update('cancel')"
          >取消任务</Btn
        >
        <Btn
          v-if="
            ['error', 'cancelled', 'rejected', 'paused'].includes(selected.status) &&
            !selected.actions?.some((s) => s.status === 'input' && s.kind !== 'agent')
          "
          class="secondary sm"
          :why="isBusy || retryWhy"
          @click="update(selected.status === 'paused' ? 'resume' : 'retry')"
          >{{
            selected.actions?.some((s) => s.status === 'input' && s.remoteId)
              ? '继续查询原任务'
              : selected.actions?.some((s) => s.outcome === 'unavailable')
                ? '重新申请未送达步骤'
                : selected.status === 'paused'
                  ? '继续办理'
                  : '重新运行'
          }}</Btn
        >
      </div>
    </div>
    <template #footer>
      <button v-if="mode !== 'detail'" class="secondary" @click="mode = 'detail'"><ArrowLeft />返回</button
      ><button v-else class="secondary" @click="closeDetail">关闭</button>
      <Btn
        class="primary"
        v-if="mode === 'reject'"
        :why="inspecting || isBusy || (!reason.trim() ? '请填写驳回原因' : '')"
        @click="update('reject')"
        >确认驳回</Btn
      >
      <Btn
        class="primary"
        v-else-if="mode === 'time'"
        :why="isBusy || (!date || Date.parse(date) <= Date.now() ? '请设置未来的时间' : '')"
        @click="update('reschedule')"
        >保存时间</Btn
      >
      <template v-else-if="canDecide"
        ><Btn
          class="secondary danger-text"
          :why="inspecting || (proposed && selfWhy) || isBusy"
          @click="mode = 'reject'"
          >驳回</Btn
        ><Btn class="primary" :why="inspecting || isBusy || selfWhy" @click="update('approve')">{{
          proposed?.kind === 'review' ? '批准继续' : '批准运行'
        }}</Btn></template
      >
    </template>
  </Modal>
</template>
<style scoped>
.task-name {
  max-width: 100%;
  font-size: 14px;
  justify-content: flex-start;
  display: flex;
}
.task-name:hover {
  color: var(--purple);
}
.task-date {
  font-size: 12px;
  min-width: 141px;
  margin: 0 clamp(0px, 1vw, 20px);
}
.task .pill {
  min-width: 66px;
  justify-content: center;
}
@media (max-width: 720px) {
  .task-date {
    margin: 0;
    display: flex;
    gap: 7px;
    align-items: center;
    flex: 1 0 52%;
  }
  .task > .grow {
    flex-basis: 50%;
  }
}
@media (max-width: 455px) {
  .tabs.task-tabs {
    width: 100%;
    justify-content: space-between;
    gap: 4px;
  }
  .tabs.task-tabs button {
    flex-direction: column;
    flex: 1 0 auto;
    height: 51px;
    gap: 3px;
  }
}
</style>
