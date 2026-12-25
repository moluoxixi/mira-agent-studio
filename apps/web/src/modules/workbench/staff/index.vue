<script setup lang="ts">
import { save } from './actions'
import { staffApi } from './client'
import { computed, onMounted, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Plus, RefreshCw, ArrowRight, Bot, UserRoundCheck, Send, NotebookPen } from '@lucide/vue'
import { caseLabels, employeeLabels, type StaffBoard, type StaffPlan } from '@mira/domain/staff'
import type { EmployeeStatus, StaffMemory } from '@mira/contracts/staff'
import { team, state } from '../../../composables/useSession'
import { current, go } from '../../../router/navigation'
import { refresh } from '../../../composables/useWorkspace'
import { admin } from '../../../permissions/access'
import { ui, confirmAction, toast, close as dismiss } from '../../../composables/useUi'
import { canAssign, color, pending } from './presentation'
import ChoiceBar from '../../../components/ChoiceBar/index.vue'
import Empty from '../../../components/Empty/index.vue'
import EmployeeRoster from './components/EmployeeRoster/index.vue'
import { useRoster } from './composables/useRoster'
import Avatar from '../../../components/Avatar/index.vue'
import ProfileForm from './components/ProfileForm/index.vue'
import EmployeeAssignment from './components/EmployeeAssignment/index.vue'
import CaseView from './components/CaseView/index.vue'
import MemoryForm from './components/MemoryForm/index.vue'
import EmployeeReview from './components/EmployeeReview/index.vue'
import EmployeeHandover from './components/EmployeeHandover/index.vue'
import EmployeePerformance from './components/EmployeePerformance/index.vue'
import { InboxTarget } from '../inbox/ui'
import { useInboxTarget } from '../inbox/public'
import MemoryList from './components/MemoryList/index.vue'
import PlanList from './components/PlanList/index.vue'
import ProfileDetails from './components/ProfileDetails/index.vue'
import TrialSteps from './components/TrialSteps/index.vue'
import CaseList from './components/CaseList/index.vue'
import './style.css'
const initializing = ref(true),
  error = ref('')
const board = shallowRef<StaffBoard>()
const [, requested, teamId, kind, itemId] = current.value.split('/')
const { target, missing, deny } = useInboxTarget(itemId)
const currentId = ref(requested || '')
const deliveries = computed(() =>
  (board.value?.deliveries || []).filter(
    (d) => !target.value || (kind === 'delivery' && d.id === target.value),
  ),
)
const plans = computed(() => (board.value?.plans || []).filter((p) => !target.value || p.id === target.value))
const employee = computed(() => board.value?.roster.find((e) => e.id === board.value?.current))
const { search, visible, showCurrent } = useRoster(board)
const keyword = ref(''),
  filter = ref('全部'),
  tab = ref('工作事项')
const tabs = computed(() => [
  '工作事项',
  '长期记忆',
  ...(employee.value?.manage ? ['工作计划'] : []),
  '工作报告',
  '档案与授权',
])
const items = computed(() =>
  [...(board.value?.trials || []), ...(board.value?.cases || [])].sort((a, b) => b.updated - a.updated),
)
const activateWhy = computed(() => pending() || board.value?.activationReason || '')
const modal = ref<
  'new' | 'example' | 'edit' | 'assign' | 'plan' | 'memory' | 'case' | 'trial' | 'delivery' | 'handover' | ''
>('')
const detail = ref(''),
  memory = ref<StaffMemory>(),
  plan = ref<StaffPlan>()
const id = team.value.id,
  user = state.value.me.id
let seq = 0,
  clock = 0,
  disposed = false
async function load(manual = false) {
  if (missing.value) return
  if (target.value && (teamId !== id || (kind === 'delivery' ? !!requested : !requested))) return deny()
  const n = ++seq
  try {
    if (manual) await refresh(id)
    const next = await staffApi(id, user).board(currentId.value)
    if (n !== seq || disposed || missing.value) return
    if (modal.value && modal.value !== 'new' && modal.value !== 'example') {
      const previous = employee.value
      const fresh = next.roster.find((entry) => entry.id === next.current)
      const revoked =
        !fresh ||
        !previous ||
        fresh.id !== previous.id ||
        fresh.rev !== previous.rev ||
        fresh.manage !== previous.manage ||
        previous.abilities.some(
          (a) =>
            a.ready && !fresh.abilities.some((v) => v.id === a.id && v.ready && (!a.personal || v.personal)),
        )
      const lost =
        (detail.value && ![...next.cases, ...(next.trials || [])].some((c) => c.id === detail.value)) ||
        (plan.value && !next.plans.some((p) => p.id === plan.value?.id)) ||
        (memory.value && !next.memories.some((m) => m.id === memory.value?.id))
      if (revoked || lost) {
        if (target.value) return deny()
        close()
        toast('岗位或可见范围已变化。已关闭原内容，请按当前授权重新打开。', true)
      }
    }
    board.value = next
    if (!target.value || kind !== 'delivery') currentId.value = next.current || ''
    if (!tabs.value.includes(tab.value)) tab.value = '工作事项'
    error.value = ''
    if (target.value) locate()
  } catch (e) {
    if (disposed || n !== seq) return
    if (target.value) return deny()
    error.value = (e as Error).message
    board.value = undefined
    modal.value = ''
    currentId.value = ''
  } finally {
    if (n === seq) initializing.value = false
  }
}
// A recipient may have no roster access. Never use an internal case or its
// delivery settings to resolve the limited progress/conclusion they received.
function locate() {
  if (kind === 'delivery') {
    if (!deliveries.value.length) deny()
    return
  }
  if (employee.value?.id !== requested) return deny()
  if (kind === 'case' && items.value.some((c) => c.id === target.value)) {
    if (!modal.value) openCase(target.value)
    return
  }
  const item = plans.value[0]
  if (kind !== 'plan' || !employee.value?.manage || !item) return deny()
  tab.value = '工作计划'
  if (!modal.value && !pausedPlan.value && (item.repeat !== 'event' || admin.value)) openPlan(item)
}
watch(missing, () => {
  initializing.value = false
  close()
  board.value = undefined
})
watch(
  () => state.value.stamp,
  () => {
    if (target.value) void load()
  },
)
function refreshVisible() {
  if (!document.hidden && !ui.dialog && !ui.pending && !error.value) void load()
}
onMounted(() => {
  void load()
  clock = window.setInterval(refreshVisible, 5000)
  document.addEventListener('visibilitychange', refreshVisible)
})
onBeforeUnmount(() => {
  disposed = true
  clearInterval(clock)
  document.removeEventListener('visibilitychange', refreshVisible)
})
function choose(target: string) {
  if (target === employee.value?.id) return
  go('staff/' + target + '/' + id)
}
function chooseTab(name: string) {
  target.value = ''
  tab.value = name
}
function close() {
  target.value = ''
  modal.value = ''
  detail.value = ''
  plan.value = undefined
  memory.value = undefined
}
function openCase(key: string, forceDetail = false) {
  detail.value = key
  modal.value = !forceDetail && board.value?.trials?.some((c) => c.id === key) ? 'trial' : 'case'
}
function deliver(key: string) {
  detail.value = key
  modal.value = 'delivery'
}
function openMemory(m?: StaffMemory) {
  memory.value = m
  modal.value = 'memory'
}
function openPlan(p?: StaffPlan) {
  plan.value = p
  modal.value = 'plan'
}
async function done() {
  close()
  await load(true)
}
async function created(key: string) {
  close()
  await refresh(id)
  if (!disposed && key !== employee.value?.id) choose(key)
  else if (!disposed) await load()
}
function clearFilter() {
  filter.value = '全部'
  keyword.value = ''
}
async function assigned(key: string) {
  clearFilter()
  tab.value = '工作事项'
  await done()
  if (!disposed && employee.value) openCase(key)
}
function status(next: EmployeeStatus) {
  const e = employee.value!
  const msg =
    next === 'trial'
      ? '将回到试岗状态。旧交付物和个人委托封存，工作计划保持暂停。完成本工号的新试岗后再确认上岗。'
      : next === 'active'
        ? '上岗后可以启用工作计划和已授权的 MCP 操作。未完成的试岗任务会转人工，已暂停的任务和计划不会自动重跑。'
        : next === 'paused'
          ? '将停止自动办理，工作计划会暂停，未完事项转人工。'
          : '将停止执行并保留档案与交接记录，离岗后无法恢复。'
  const label =
    next === 'trial'
      ? '重新试岗'
      : next === 'active'
        ? '确认上岗'
        : next === 'paused'
          ? '停用并交接'
          : '办理离岗'
  confirmAction(
    e.name + ' · ' + label,
    msg,
    async () => {
      dismiss()
      if (await save({ op: 'status', staff: e.id, rev: e.rev, status: next }, '已更新岗位状态')) await done()
    },
    label,
    next !== 'active',
  )
}
function forget(m: StaffMemory) {
  const e = employee.value!
  confirmAction(
    '删除这条记忆？',
    '删除后不再用于新任务。引用这条记忆的任务将停止，依赖原文的旧结果会隐藏。',
    async () => {
      dismiss()
      if (await save({ op: 'forget', staff: e.id, id: m.id, rev: m.rev, lane: m.lane }, '已删除记忆'))
        await done()
    },
    '确认删除',
    true,
  )
}
function changePlan(p: StaffPlan, op: 'pausePlan' | 'removePlan') {
  const e = employee.value!
  const label = op === 'removePlan' ? '删除' : '暂停'
  confirmAction(
    label + '工作计划？',
    '「' + p.title + '」将停止生成新事项。未完成的自动执行会停止，已生成的事项保留给人工核对。',
    async () => {
      dismiss()
      if (await save({ op, staff: e.id, id: p.id, rev: p.rev }, '计划已更新')) await done()
    },
    '确认' + label,
    op === 'removePlan',
  )
}
const pausedPlan = computed(() =>
  employee.value?.status !== 'active' ? '请先在档案中确认上岗，再启用周期任务' : canAssign(employee.value),
)
</script>
<template>
  <div class="staff-page">
    <header class="page-head web-header">
      <div>
        <h1>数字员工</h1>
        <p>分配岗位和能力，跟进每一件交办的工作。</p>
      </div>
      <div v-if="!missing && !(target && initializing)" class="row wrap">
        <Btn class="ico" tip="刷新员工与事项" :why="pending()" @click="load(true)"><RefreshCw /></Btn>
        <button v-if="admin" class="primary" @click="modal = 'new'"><Plus />新建数字员工</button>
      </div>
    </header>
    <InboxTarget v-if="missing" list="staff" label="查看员工名册" />
    <section v-else-if="deliveries.length" class="employee-inbox">
      <h3>接收的岗位进度与结论</h3>
      <div class="row wrap" v-for="d in deliveries" :key="d.id">
        <span class="grow"
          >{{ d.name }} · {{ d.code }}<small>事项 {{ d.id }}</small></span
        >
        <span class="chip">{{ caseLabels[d.status] }}</span>
        <strong v-if="d.conclusion">{{ d.conclusion }}</strong>
        <small v-else>{{ d.level === 'progress' ? '仅可查看进度' : '尚未发布核对结论' }}</small>
      </div>
      <button v-if="target" class="text-btn" @click="close">查看全部交付</button>
    </section>
    <p v-if="error" class="info warn">
      {{ error }} <button class="text-btn" @click="load(true)">重新加载</button>
    </p>
    <p v-else-if="initializing" class="hint">正在读取员工名册…</p>
    <div
      v-else-if="!missing && !(target && kind === 'delivery') && (!employee || !board)"
      class="staff-welcome"
    >
      <div class="welcome-art" aria-hidden="true">
        <div class="staff-illustration">
          <i /><span class="id-handle" /><Avatar :icon="0" :size="80" /> <strong>小勤</strong
          ><span>交接跟进员</span><code>AI-0001</code>
        </div>
      </div>
      <div class="welcome-copy">
        <p class="welcome-label">岗位示例 · 门店交接</p>
        <h2>{{ admin ? '让小勤跟进每次交接' : '还没有可以委托的数字员工' }}</h2>
        <p>
          {{
            admin
              ? '从一个已发布的 Agent 开始。小勤会整理交接记录、记住你的要求，提醒你核对缺少负责人或时间的事项。'
              : '管理员授权后，可在这里交办工作、查看进度和管理个人记忆。'
          }}
        </p>
        <div class="welcome-points">
          <span><Bot />独立岗位授权</span><span><NotebookPen />长期记忆</span
          ><span><UserRoundCheck />人工核验</span>
        </div>
        <button v-if="admin" class="secondary" @click="modal = 'example'">
          用交接示例试岗<ArrowRight />
        </button>
        <button v-else class="secondary" @click="go('agents')">前往 Agent 中心<ArrowRight /></button>
      </div>
    </div>
    <div
      class="staff-workspace"
      v-else-if="!missing && !(target && kind === 'delivery') && employee && board"
    >
      <EmployeeRoster
        v-model:search="search"
        :items="visible"
        :total="board.roster.length"
        :current="employee.id"
        @choose="choose"
      />
      <Empty
        v-if="!showCurrent"
        :title="visible.length ? '请选择要查看的员工' : '没有匹配的员工'"
        :detail="
          visible.length
            ? '请从筛选后的名册中选择员工，再查看档案或交办任务。'
            : '请换一个姓名、工号、部门或岗位试试。'
        "
      >
        <button class="text-btn" @click="search = ''">清除搜索</button>
      </Empty>
      <section class="staff-desk" v-else>
        <div class="desk-header">
          <div class="id-badge" aria-hidden="true">
            <span class="id-handle" /><Avatar :icon="color(employee.code)" :size="49" />
          </div>
          <div class="desk-who grow">
            <div class="row wrap">
              <h2>{{ employee.name }}</h2>
              <span class="duty-tag" :class="employee.status">{{ employeeLabels[employee.status] }}</span>
            </div>
            <p>{{ employee.department }} · {{ employee.title }}</p>
            <div class="row wrap">
              <code>{{ employee.code }}</code><small>主管 {{ employee.managerName }}</small>
            </div>
          </div>
          <div class="row wrap desk-actions">
            <button
              v-if="admin && employee.status !== 'retired'"
              class="text-btn"
              @click="modal = 'handover'"
            >
              交接岗位
            </button>
            <Btn v-if="admin && employee.status !== 'retired'" class="secondary" @click="modal = 'edit'"
              >编辑档案</Btn
            >
            <Btn class="primary" :why="pending() || canAssign(employee)" @click="modal = 'assign'"
              ><Send />{{ employee.status === 'trial' ? '交办试岗任务' : '交办任务' }}</Btn
            >
          </div>
        </div>
        <ChoiceBar
          class="staff-tabs"
          label="员工信息"
          :options="tabs"
          :selected="tab"
          @select="chooseTab"
          v-slot="{ value }"
        >
          <span v-if="value === '工作事项' && employee.attention">{{ employee.attention }}</span>
        </ChoiceBar>
        <div class="desk-content">
          <template v-if="tab === '工作事项'">
            <TrialSteps
              v-if="employee.status === 'trial' && employee.manage"
              :board="board"
              :employee="employee"
              :activate-why="activateWhy"
              @open="openCase"
              @assign="modal = 'assign'"
              @activate="status('active')"
            />
            <div v-if="canAssign(employee)" class="info warn">
              {{ canAssign(employee) }} <button class="text-btn" @click="tab = '档案与授权'">查看档案</button>
            </div>
            <CaseList
              :employee="employee"
              :items="items"
              v-model:filter="filter"
              v-model:keyword="keyword"
              @open="openCase"
              @deliver="deliver"
              @assign="modal = 'assign'"
              @clear="clearFilter"
            />
          </template>
          <MemoryList
            v-else-if="tab === '长期记忆'"
            :employee="employee"
            :memories="board.memories"
            @edit="openMemory"
            @remove="forget"
          />
          <PlanList
            v-else-if="tab === '工作计划'"
            :plans="plans"
            :targeted="!!target"
            :paused-plan="pausedPlan"
            @edit="openPlan"
            @change="changePlan"
            @all="close"
            @open="openCase"
          />
          <EmployeePerformance
            v-else-if="tab === '工作报告'"
            :employee="employee"
            :key="employee.id"
            @open="openCase"
          />

          <ProfileDetails
            v-else
            :board="board"
            :employee="employee"
            :activate-why="activateWhy"
            @open="openCase"
            @trial="chooseTab('工作事项')"
            @status="status"
          />
        </div>
      </section>
    </div>
    <ProfileForm
      v-if="admin && ['new', 'example', 'edit'].includes(modal)"
      :profile="modal === 'edit' ? employee?.profile : undefined"
      :sample="modal === 'example'"
      @done="created"
      @close="close"
    />
    <template v-if="employee && board">
      <EmployeeHandover
        v-if="modal === 'handover' && admin"
        :employee="employee"
        @close="close"
        @done="done"
      />
      <EmployeeReview
        v-if="modal === 'trial' || modal === 'delivery'"
        :id="detail"
        :employee="employee"
        :contacts="board.contacts || []"
        :trial="modal === 'trial'"
        @open="openCase($event, true)"
        @close="done"
        @done="done"
      />
      <EmployeeAssignment
        v-if="modal === 'assign' || modal === 'plan'"
        :employee="employee"
        :recurring="modal === 'plan'"
        :plan="plan"
        :contacts="board.contacts || []"
        @close="close"
        @done="modal === 'plan' ? done() : assigned($event)"
      />
      <MemoryForm v-if="modal === 'memory'" :employee="employee" :item="memory" @close="close" @done="done" />
      <CaseView
        v-if="modal === 'case'"
        :id="detail"
        :employee="employee"
        :colleagues="board.colleagues"
        @close="done"
        @changed="load(true)"
      />
    </template>
  </div>
</template>
<style scoped>
.employee-inbox {
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 16px 18px;
  margin-bottom: 20px;
}
.employee-inbox .row {
  padding-top: 12px;
}
.employee-inbox small {
  display: block;
}
@media (max-width: 620px) {
  .employee-inbox {
    padding: 14px;
  }
}
</style>
