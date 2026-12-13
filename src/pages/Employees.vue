<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, shallowRef } from 'vue'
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
import { jobLabel } from '../../shared/web'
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
  close as dismiss,
} from '../studio'
import { save, stopped, canAssign, color, pending } from '../components/staff/api'
import Avatar from '../components/Avatar.vue'
import ProfileForm from '../components/staff/ProfileForm.vue'
import AssignForm from '../components/staff/AssignForm.vue'
import CaseView from '../components/staff/CaseView.vue'
import MemoryForm from '../components/staff/MemoryForm.vue'
import StaffReport from '../components/staff/StaffReport.vue'
import './staff.css'
const initializing = ref(true),
  error = ref('')
const board = shallowRef<StaffBoard>()
const currentId = ref(current.value.split('/')[1] || '')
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
const needs = (c: CaseSummary) =>
  !finalCase(c.status) && (!!c.escalated || ['offered', 'review', 'human', 'failed'].includes(c.status))
const filtered = computed(() => {
  const key = keyword.value.trim().toLowerCase()
  return (
    board.value?.cases.filter(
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
const modal = ref<'new' | 'example' | 'edit' | 'assign' | 'plan' | 'memory' | 'case' | ''>('')
const detail = ref(''),
  memory = ref<StaffMemory>(),
  plan = ref<StaffPlan>()
const id = team.value.id,
  user = state.value.me.id
let seq = 0,
  clock = 0,
  disposed = false
async function load(manual = false) {
  const n = ++seq
  try {
    if (manual) await refresh(id)
    const next = await api<StaffBoard>('staff', { op: 'board', team: id, staff: currentId.value }, user)
    if (n !== seq || disposed) return
    board.value = next
    currentId.value = next.current || ''
    if (!tabs.value.includes(tab.value)) tab.value = '工作事项'
    error.value = ''
  } catch (e) {
    if (disposed || n !== seq) return
    error.value = (e as Error).message
    board.value = undefined
    modal.value = ''
    currentId.value = ''
  } finally {
    if (n === seq) initializing.value = false
  }
}
onMounted(() => {
  void load()
  clock = window.setInterval(() => {
    if (!document.hidden && !modal.value && !ui.dialog && !ui.pending && !error.value) void load()
  }, 5000)
})
onBeforeUnmount(() => {
  disposed = true
  clearInterval(clock)
})
function choose(target: string) {
  if (target === employee.value?.id) return
  go('staff/' + target + '/' + id)
}
function close() {
  modal.value = ''
  detail.value = ''
  plan.value = undefined
  memory.value = undefined
}
function openCase(key: string) {
  detail.value = key
  modal.value = 'case'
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
    next === 'active'
      ? '上岗后可以启用工作计划和已授权的 MCP 操作。未完成的试岗任务会转人工，已暂停的任务和计划不会自动重跑。'
      : next === 'paused'
        ? '将停止自动办理，工作计划会暂停，未完事项转人工。'
        : '将停止执行并保留档案与交接记录，离岗后无法恢复。'
  const label = next === 'active' ? '确认上岗' : next === 'paused' ? '停用并交接' : '办理离岗'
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
    '删除后不再用于新任务。正在引用这条记忆的任务将停止，已生成的结果仍保留。',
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
    '「' + p.title + '」将停止生成新事项，已生成的事项仍会保留。',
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
const statusName = (c: CaseSummary) =>
  c.status === 'working' && c.jobStatus ? jobLabel[c.jobStatus] : caseLabels[c.status]
</script>
<template>
  <div class="staff-page">
    <header class="page-head web-header">
      <div>
        <h1>数字员工</h1>
        <p>分配岗位和能力，跟进每一件交办的工作。</p>
      </div>
      <div class="row wrap">
        <Btn class="ico" tip="刷新员工与事项" :why="pending()" @click="load(true)"><RefreshCw /></Btn>
        <button v-if="admin" class="primary" @click="modal = 'new'"><Plus />新建数字员工</button>
      </div>
    </header>
    <p v-if="error" class="info warn">
      {{ error }} <button class="text-btn" @click="load(true)">重新加载</button>
    </p>
    <p v-else-if="initializing" class="hint">正在读取员工名册…</p>
    <div v-else-if="!employee || !board" class="staff-welcome">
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
    <div class="staff-workspace" v-else>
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
            <Btn v-if="admin && employee.status !== 'retired'" class="secondary" @click="modal = 'edit'"
              >编辑档案</Btn
            >
            <Btn class="primary" :why="pending() || canAssign(employee)" @click="modal = 'assign'"
              ><Send />交办任务</Btn
            >
          </div>
        </div>
        <div class="staff-tabs" aria-label="员工信息">
          <button
            v-for="k in tabs"
            :key="k"
            :class="{ on: k === tab }"
            :aria-pressed="tab === k"
            @click="tab = k"
          >
            {{ k }}<span v-if="k === '工作事项' && employee.attention">{{ employee.attention }}</span>
          </button>
        </div>
        <div class="desk-content">
          <template v-if="tab === '工作事项'">
            <div v-if="employee.status === 'trial' && admin" class="info row wrap">
              <span class="grow">试岗期间只向主管和管理员开放，工作计划和工具操作暂不可用。</span>
              <Btn class="text-btn" :why="canAssign(employee)" @click="status('active')"
                >确认上岗<ArrowRight
              /></Btn>
            </div>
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
              <button v-for="c in filtered" :key="c.id" class="case-row" @click="openCase(c.id)">
                <span class="case-glyph" :class="{ hot: needs(c), done: c.status === 'closed' }"
                  ><AlarmClock v-if="c.escalated && !finalCase(c.status)" /><BookOpenCheck
                    v-else-if="c.status === 'closed'" /><FolderClock v-else
                /></span>
                <span class="grow ellipsis">
                  <strong class="ellipsis">{{ c.title }}</strong>
                  <small class="ellipsis"
                    >{{
                      c.lane === 'personal'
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
                  >{{ c.escalated && !finalCase(c.status) ? '已超时 · ' : '' }}{{ statusName(c) }}</span
                ><ChevronRight :size="15" />
              </button>
            </div>
            <div class="staff-blank" v-else>
              <FolderClock />
              <h3>{{ board.cases.length ? '没有匹配的事项' : '还没有工作事项' }}</h3>
              <p>
                {{
                  board.cases.length
                    ? '可以切换筛选条件或清空搜索。'
                    : '交办一项具体工作，执行结果会在这里等你核验。'
                }}
              </p>
              <button v-if="board.cases.length" class="text-btn" @click="clearFilter">清除筛选</button>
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
            <section v-for="p in board.plans" :key="p.id" class="staff-entry">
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
          <StaffReport
            v-else-if="tab === '工作报告'"
            :employee="employee"
            :items="board.cases"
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
                  :why="pending() || (!employee.abilities.length ? '请先分配可用 Agent' : '')"
                  @click="status('active')"
                  >{{ employee.status === 'paused' ? '恢复上岗' : '确认上岗' }}</Btn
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
      <AssignForm
        v-if="modal === 'assign' || modal === 'plan'"
        :employee="employee"
        :recurring="modal === 'plan'"
        :plan="plan"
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
