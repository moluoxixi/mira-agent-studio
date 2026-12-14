<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import {
  Plus,
  RefreshCw,
  Search,
  ChevronRight,
  ArrowRight,
  SquarePen,
  Trash2,
  Pin,
  Clock3,
  CalendarClock,
  BookOpenCheck,
  Bot,
  UserRoundCheck,
  LockKeyhole,
  FolderClock,
  Send,
  AlarmClock,
  NotebookPen,
} from '@lucide/vue'
import {
  caseLabels,
  employeeLabels,
  repeatLabels,
  finalCase,
  type EmployeeStatus,
  type StaffBoard,
  type StaffMemory,
  type StaffPlan,
  type CaseSummary,
} from '../../shared/staff'
import {
  team,
  state,
  current,
  go,
  api,
  refresh,
  dateTime,
  admin,
  ui,
  confirmAction,
  toast,
  close as dismiss,
} from '../studio'
import { save, stopped, canAssign, color, pending, caseStatus } from '../components/staff/api'
import Avatar from '../components/Avatar.vue'
import Btn from '../components/EmployeeButton.vue'
import ProfileForm from '../components/staff/ProfileForm.vue'
import AssignForm from '../components/EmployeeAssignment.vue'
import CaseView from '../components/staff/CaseView.vue'
import MemoryForm from '../components/staff/MemoryForm.vue'
import EmployeeReview from '../components/EmployeeReview.vue'
import EmployeeHandover from '../components/EmployeeHandover.vue'
import EmployeePerformance from '../components/EmployeePerformance.vue'
import InboxTarget, { useInboxTarget } from '../components/InboxTarget.vue'
import './staff.css'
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
const search = ref(''),
  keyword = ref(''),
  filter = ref('全部'),
  tab = ref('工作事项')
const visible = computed(() => {
  const key = search.value.trim().toLowerCase()
  return (
    board.value?.roster.filter((e) =>
      [e.name, e.code, e.department, e.title].join(' ').toLowerCase().includes(key),
    ) || []
  )
})
const tabs = computed(() => [
  '工作事项',
  '长期记忆',
  ...(employee.value?.manage ? ['工作计划'] : []),
  '工作报告',
  '档案与授权',
])
const groups = ['全部', '待处理', '办理中', '已结束']
const items = computed(() =>
  [...(board.value?.trials || []), ...(board.value?.cases || [])].sort((a, b) => b.updated - a.updated),
)
const activateWhy = computed(() => pending() || board.value?.activationReason || '')
const trial = computed(() => board.value?.pendingTrial)
const trialConfirmed = computed(() => employee.value?.profile?.trial && !board.value?.activationReason)
const needs = (c: CaseSummary) =>
  !finalCase(c.status) && (!!c.escalated || ['offered', 'review', 'human', 'failed'].includes(c.status))
const filtered = computed(() => {
  const key = keyword.value.trim().toLowerCase()
  return (
    items.value.filter(
      (c) =>
        (c.title + ' ' + c.id).toLowerCase().includes(key) &&
        (filter.value === '全部' ||
          (filter.value === '待处理'
            ? needs(c)
            : filter.value === '已结束'
              ? finalCase(c.status)
              : !finalCase(c.status))),
    ) || []
  )
})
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
    const next = await api<StaffBoard>('staff', { op: 'board', team: id, staff: currentId.value }, user)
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
      <section class="employee-rail" aria-label="员工名册">
        <div class="row">
          <h3>员工名册</h3>
          <small>{{ board.roster.length }}</small>
        </div>
        <label class="search roster-search"
          ><Search /><input aria-label="搜索员工" v-model="search" placeholder="姓名、工号或部门"
        /></label>
        <div class="employee-options">
          <button
            v-for="d in visible"
            :key="d.id"
            :class="{ chosen: d.id === employee.id }"
            :aria-pressed="d.id === employee.id"
            @click="choose(d.id)"
          >
            <Avatar :icon="color(d.code)" :size="38" />
            <span class="grow ellipsis"
              ><strong class="ellipsis">{{ d.name }}</strong
              ><small class="ellipsis">{{ d.title }}</small></span
            >
            <span v-if="d.attention" class="attention" :title="d.attention + ' 项待处理'">{{
              d.attention
            }}</span>
            <span v-else class="duty-dot" :class="d.status" :title="employeeLabels[d.status]" />
          </button>
          <p class="hint" v-if="!visible.length">没有匹配的员工</p>
        </div>
      </section>
      <section class="staff-desk">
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
        <div class="staff-tabs" aria-label="员工信息">
          <button
            v-for="k in tabs"
            :key="k"
            :class="{ on: k === tab }"
            :aria-pressed="tab === k"
            @click="chooseTab(k)"
          >
            {{ k }}<span v-if="k === '工作事项' && employee.attention">{{ employee.attention }}</span>
          </button>
        </div>
        <div class="desk-content">
          <template v-if="tab === '工作事项'">
            <section v-if="employee.status === 'trial' && employee.manage" class="trial-strip">
              <div class="row wrap">
                <strong>{{
                  trialConfirmed ? '试岗交付已确认' : trial ? '等待核验试岗交付物' : '先交办一件试岗任务'
                }}</strong>
                <span class="push hint">{{ employee.code }}</span>
              </div>
              <ol aria-label="上岗进度">
                <li :class="{ passed: !!board.trials?.length }">交办试岗</li>
                <li :class="{ passed: !!trialConfirmed }">确认交付</li>
                <li>管理员上岗确认</li>
              </ol>
              <p v-if="trialConfirmed && employee.profile?.trial">
                {{ employee.profile.trial.name }} 于
                {{ dateTime(employee.profile.trial.at) }} 已确认本工号的交付物。
              </p>
              <p v-else-if="employee.profile?.trial" class="danger-text">{{ board.activationReason }}</p>
              <p v-else>由主管或管理员核验试岗结果。正式上岗后，才能启用计划和已授权的工具操作。</p>
              <div class="row wrap">
                <button v-if="trial" class="primary sm" @click="openCase(trial)">核验试岗交付物</button>
                <button
                  v-else-if="trialConfirmed && employee.profile?.trial"
                  class="text-btn"
                  @click="openCase(employee.profile.trial.caseId)"
                >
                  查看试岗记录
                </button>
                <Btn v-else class="text-btn" :why="pending() || canAssign(employee)" @click="modal = 'assign'"
                  >开始试岗</Btn
                >
                <Btn v-if="admin" class="secondary sm" :why="activateWhy" @click="status('active')"
                  >确认上岗<ArrowRight
                /></Btn>
                <small v-else>上岗由团队管理员确认</small>
              </div>
            </section>
            <div v-if="canAssign(employee)" class="info warn">
              {{ canAssign(employee) }} <button class="text-btn" @click="tab = '档案与授权'">查看档案</button>
            </div>
            <div class="row wrap case-controls">
              <div class="case-filters">
                <button v-for="g in groups" :key="g" :aria-pressed="filter === g" @click="filter = g">
                  {{ g }}
                </button>
              </div>
              <label class="search push"
                ><Search /><input v-model="keyword" aria-label="搜索事项" placeholder="搜索事项"
              /></label>
            </div>
            <div v-if="filtered.length">
              <div v-for="c in filtered" :key="c.id" class="employee-row">
                <button class="case-row" @click="openCase(c.id)">
                  <span class="case-glyph" :class="{ hot: needs(c), done: c.status === 'closed' }"
                    ><AlarmClock v-if="c.escalated && !finalCase(c.status)" /><BookOpenCheck
                      v-else-if="c.status === 'closed'" /><FolderClock v-else
                  /></span>
                  <span class="grow ellipsis">
                    <strong class="ellipsis">{{ c.title }}</strong>
                    <small class="ellipsis"
                      >{{
                        c.trial
                          ? '试岗'
                          : c.lane === 'personal'
                            ? '个人委托'
                            : c.from
                              ? '协办 · ' + c.from
                              : c.plan
                                ? '计划任务'
                                : '岗位工作'
                      }}
                      ·
                      {{
                        finalCase(c.status)
                          ? '结束 ' + dateTime(c.ended!)
                          : c.remindAt
                            ? '提醒 ' + dateTime(c.remindAt)
                            : '截止 ' + dateTime(c.deadline)
                      }}</small
                    >
                  </span>
                  <span class="row case-state" :class="{ urgent: needs(c) }"
                    >{{ c.escalated && !finalCase(c.status) ? '已超时 · ' : ''
                    }}{{ c.confirmation ? '试岗已确认' : caseStatus(c) }}</span
                  ><ChevronRight :size="15" />
                </button>
                <button
                  v-if="
                    !c.trial &&
                    c.lane === 'post' &&
                    employee.manage &&
                    employee.status === 'active' &&
                    !['working', 'cancelled', 'offered'].includes(c.status)
                  "
                  class="text-btn delivery-link"
                  @click="deliver(c.id)"
                >
                  {{ c.recipients?.length ? '交付范围 · ' + c.recipients.length : '设置交付' }}
                </button>
              </div>
            </div>
            <div class="staff-blank" v-else>
              <FolderClock />
              <h3>{{ items.length ? '没有匹配的事项' : '还没有工作事项' }}</h3>
              <p>
                {{
                  items.length
                    ? '可以切换筛选条件或清空搜索。'
                    : '交办一项具体工作，执行结果会在这里等你核验。'
                }}
              </p>
              <button v-if="items.length" class="text-btn" @click="clearFilter">清除筛选</button>
              <button v-else-if="!canAssign(employee)" class="text-btn" @click="modal = 'assign'">
                交办第一项任务<ArrowRight />
              </button>
            </div>
          </template>
          <template v-else-if="tab === '长期记忆'">
            <div class="row wrap section-heading">
              <p class="hint grow">每次优先引用置顶内容，再选相关或近期记忆，最多 5 条。</p>
              <Btn class="secondary" :why="stopped(employee)" @click="openMemory()"><Plus />新增记忆</Btn>
            </div>
            <section class="staff-entry" v-for="m in board.memories" :key="m.id">
              <div class="row wrap">
                <span class="chip" :class="{ purple: m.lane === 'post' }"
                  ><LockKeyhole v-if="m.lane === 'personal'" :size="12" />{{
                    m.lane === 'post' ? '岗位记忆' : '我的个人记忆'
                  }}</span
                >
                <Pin v-if="m.pinned" class="purple" :size="14" />
                <small>{{ dateTime(m.updated) }} · {{ m.by }}</small>
                <div class="row push">
                  <Btn class="ico" tip="编辑记忆" :why="stopped(employee)" @click="openMemory(m)"
                    ><SquarePen /></Btn
                  ><Btn class="ico" tip="删除记忆" @click="forget(m)"><Trash2 /></Btn>
                </div>
              </div>
              <p>{{ m.text }}</p>
            </section>
            <div v-if="!board.memories.length" class="staff-blank">
              <NotebookPen />
              <h3>还没有记忆</h3>
              <p>保存已核实的经验或长期偏好。任务不会自动写入记忆。</p>
            </div>
          </template>
          <template v-else-if="tab === '工作计划'">
            <div class="row wrap section-heading">
              <p class="hint grow">按北京时间定期派单，也可由已授权的业务系统触发。</p>
              <Btn class="secondary" :why="pausedPlan" @click="openPlan()"><Plus />新建计划</Btn>
            </div>
            <div class="info row wrap" v-if="target">
              <span class="grow">{{
                pausedPlan ||
                (plans[0]?.repeat === 'event' && !admin
                  ? '业务事件计划需由管理员启用'
                  : '已定位到待办中的计划')
              }}</span>
              <button class="text-btn" @click="close">查看全部计划</button>
            </div>
            <section v-for="p in plans" :key="p.id" class="staff-entry">
              <div class="row wrap">
                <CalendarClock :size="17" /><strong>{{ p.title }}</strong
                ><span class="chip">{{ p.active ? '已启用' : '已暂停' }}</span>
                <div class="row wrap push" v-if="p.repeat !== 'event' || state.role === 'owner'">
                  <button v-if="p.active" class="text-btn" @click="changePlan(p, 'pausePlan')">暂停</button>
                  <Btn class="text-btn" :why="pausedPlan" @click="openPlan(p)">{{
                    p.active ? '编辑' : '重新启用'
                  }}</Btn>
                  <Btn class="ico" tip="删除计划" @click="changePlan(p, 'removePlan')"><Trash2 /></Btn>
                </div>
              </div>
              <p>{{ p.instruction }}</p>
              <div class="row wrap hint">
                <Clock3 :size="15" />{{
                  p.repeat === 'weekly' ? '每周' + '日一二三四五六'[p.day] : repeatLabels[p.repeat]
                }}
                {{ p.repeat === 'event' ? p.source : p.time }} · 限 {{ p.hours }} 小时 ·
                {{ p.useMemory === false ? '不参考记忆' : '参考岗位记忆'
                }}<template v-if="p.active && p.repeat !== 'event'"> · 下次 {{ dateTime(p.next) }}</template>
                <button v-if="p.last" class="text-btn push" @click="openCase(p.last)">
                  最近事项<ChevronRight />
                </button>
              </div>
              <p v-if="p.error" class="danger-text">{{ p.error }}</p>
            </section>
            <div v-if="!board.plans.length" class="staff-blank">
              <CalendarClock />
              <h3>还没有工作计划</h3>
              <p>{{ pausedPlan || '设置周期计划，或由管理员连接业务事件。' }}</p>
            </div>
          </template>
          <EmployeePerformance
            v-else-if="tab === '工作报告'"
            :employee="employee"
            :key="employee.id"
            @open="openCase"
          />

          <template v-else>
            <section class="staff-entry first">
              <h3>岗位职责</h3>
              <p>{{ employee.duties }}</p>
              <div class="hint">
                负责人 {{ employee.managerName }} ·
                {{ employee.until ? '授权至 ' + dateTime(employee.until) : '未设置到期时间' }}
              </div>
            </section>
            <section v-if="employee.profile" class="staff-entry">
              <h3>试岗与交接</h3>
              <p v-if="employee.profile.trial">
                {{ employee.profile.trial.name }} 于 {{ dateTime(employee.profile.trial.at) }} 核验通过 ·
                Agent v{{ employee.profile.trial.v }}
              </p>
              <p v-else>{{ board.activationReason || '请先完成试岗交付核验。' }}</p>
              <button
                v-if="
                  employee.profile.trial &&
                  board.trials?.some((c) => c.id === employee?.profile?.trial?.caseId)
                "
                class="text-btn"
                @click="openCase(employee.profile.trial.caseId)"
              >
                查看试岗交付物<ChevronRight />
              </button>
              <button v-else-if="employee.status === 'trial'" class="text-btn" @click="tab = '工作事项'">
                前往试岗<ChevronRight />
              </button>
              <p v-if="employee.profile.handover">
                最近一次交接于 {{ dateTime(employee.profile.handover.at) }}，共移交
                {{ employee.profile.handover.count }} 件岗位工作。
              </p>
              <p v-if="admin" class="hint">
                更换主管请使用「交接岗位」逐项授权。直接编辑主管不会移交旧事项，未选岗位记忆会封存。岗位职责、Agent
                或工具范围变化后需重新试岗。
              </p>
            </section>
            <section class="staff-entry">
              <h3>已分配的 Agent</h3>
              <div v-for="a in employee.abilities" :key="a.id" class="row wrap agent-row">
                <Bot :size="17" /><strong>{{ a.name }}</strong
                ><small>v{{ a.v }}</small>
                <span class="hint">{{ a.tools.length }} 项工具授权</span>
                <span class="push hint" :class="{ 'danger-text': !a.ready }">{{
                  a.ready ? '已授权' : stopped(employee) ? '已暂停' : '版本或范围已变化'
                }}</span>
              </div>
              <p v-if="!employee.abilities.length" class="hint">
                暂无可用能力。请管理员在档案中绑定已发布的 Agent。
              </p>
              <template v-for="a in employee.abilities" :key="'scope-' + a.id">
                <div v-for="g in a.tools" :key="g.service.id + g.cap.id" class="hint scope-line">
                  {{ a.name }} · {{ g.service.name }} · {{ g.cap.name }} ·
                  {{ g.limit || (employee.manage ? '由业务系统核验数据范围' : '执行时核验岗位和个人权限') }}
                </div>
              </template>
            </section>
            <section v-if="employee.profile" class="staff-entry">
              <h3>个人委托权限</h3>
              <p>主管和管理员可以办理岗位工作。其他受邀成员只能提交个人委托，彼此的记忆和结果独立。</p>
              <div class="row wrap">
                <span
                  class="chip"
                  v-for="m in team.members.filter((m) => employee?.profile?.dispatchers.includes(m.id))"
                  :key="m.id"
                  >{{ m.name }}</span
                >
                <span v-if="!employee.profile.dispatchers.length" class="hint">没有额外授权的成员</span>
              </div>
            </section>
            <section class="staff-entry" v-if="admin">
              <div class="row wrap">
                <button class="text-btn" @click="go('usage')">成员用量与预算<ChevronRight /></button>
                <button class="text-btn" @click="go('runs')">运行记录<ChevronRight /></button>
              </div>
              <div v-if="employee.status !== 'retired'" class="row wrap status-actions">
                <Btn
                  v-if="employee.status !== 'active'"
                  class="primary"
                  :why="activateWhy"
                  @click="status('active')"
                  >{{ employee.status === 'paused' ? '恢复上岗' : '确认上岗' }}</Btn
                >
                <Btn
                  v-if="employee.status !== 'trial' && board.activationReason"
                  class="secondary"
                  :why="
                    pending() ||
                    (employee.until && employee.until <= Date.now() ? '请先编辑档案延长岗位授权' : '')
                  "
                  @click="status('trial')"
                  >重新试岗</Btn
                >
                <button v-if="employee.status !== 'paused'" class="secondary" @click="status('paused')">
                  停用并交接
                </button>
                <button class="text-btn danger-text push" @click="status('retired')">办理离岗</button>
              </div>
            </section>
          </template>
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
      <AssignForm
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
.employee-inbox,
.trial-strip {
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
.trial-strip {
  background: var(--paper);
  border-color: var(--lav);
  display: grid;
  gap: 12px;
}
.trial-strip ol {
  padding: 0;
  list-style: none;
  display: flex;
  gap: 5px;
  counter-reset: trial;
}
.trial-strip li {
  flex: 1;
  min-width: 0;
  border-top: 4px solid var(--line);
  padding: 7px 0 0;
  color: var(--text);
  font-size: 12px;
}
.trial-strip li.passed {
  border-color: var(--green);
}
.trial-strip p {
  font-size: 13px;
  color: var(--text);
}
.employee-row {
  display: flex;
  align-items: center;
  gap: 14px;
  border-bottom: 1px solid var(--line);
}
.employee-row:last-child,
.employee-row .case-row {
  border: 0;
}
.employee-row .case-row {
  min-width: 0;
  flex: 1;
}
.employee-row .delivery-link {
  font-size: 12px;
}
@media (max-width: 620px) {
  .employee-row {
    align-items: stretch;
    flex-direction: column;
    gap: 0;
  }
  .employee-row .delivery-link {
    align-self: flex-end;
    margin: -6px 0 12px;
  }
  .employee-inbox,
  .trial-strip {
    padding: 14px;
  }
  .trial-strip li {
    font-size: 11px;
  }
}
</style>
