<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { Download, RefreshCw } from '@lucide/vue'
import { admin } from '../../../permissions/access'
import { requestBilling } from './api'
import { attempt, toast, ui } from '../../../composables/useUi'
import { current, go } from '../../../router/navigation'
import { refresh } from '../../../composables/useWorkspace'
import { state, team } from '../../../composables/useSession'
import { csv } from '../../../utils/files/download'
import type { Action } from '@mira/domain/types'
import type { Commit, Dialog, Drill, Panel, PlatformRow, Report } from '@mira/domain/billing'
import { billingCsv, overviewCsv } from '@mira/domain/billing-csv'
import { billingFilters, billingLogPath, billingPath, emptyFilters } from '@mira/domain/billing-navigation'
import BillingSummary from './components/BillingSummary/index.vue'
import BillingLedger from './components/BillingLedger/index.vue'
import BillingOperations from './components/BillingOperations/index.vue'
import BillingControls from './components/BillingControls/index.vue'
import BillingDialog from './components/BillingDialog/index.vue'
const data = ref<Report>(),
  panel = ref<Panel>(),
  platform = ref<PlatformRow[]>([]),
  dialog = ref<Action>()
const labels = {
  overview: '使用概览',
  ledger: '任务账单',
  budget: '预算与限制',
  alerts: '告警中心',
  grants: '临时提额',
  monitor: '运行监控',
  analysis: '成本分析',
  audit: '运营审计',
  platform: '跨团队总览',
}
type Section = keyof typeof labels
const tabs = computed(() =>
  (Object.keys(labels) as Section[]).filter(
    (k) => (k !== 'platform' || state.value.me.operator) && (k !== 'audit' || admin.value),
  ),
)
const tab = computed(() => tabs.value.find((t) => t === current.value.split('/')[1]) || 'overview')
const focus = computed(() => current.value.split('/')[2] || '')
const initial = billingFilters(current.value, team.value.id)
const search = ref(initial.search),
  days = ref(initial.days),
  from = ref(initial.from),
  to = ref(initial.to),
  target = ref(''),
  task = ref('')
const section = (v: string) =>
  go(billingPath(v, team.value.id, search.value, days.value, from.value, to.value))
const applied = ref(emptyFilters())
const openLog = (id: string) => {
  if (data.value) go(billingLogPath(id, team.value.id, data.value, applied.value))
}
const reportTab = computed(() =>
  ['overview', 'ledger', 'monitor', 'analysis', 'platform'].includes(tab.value),
)
const selected = computed(() => platform.value.filter((p) => !target.value || target.value === p.id))
const loading = ref(false),
  failed = ref(false)
const alerts = computed(() => panel.value?.alerts.filter((a) => !a.ack && !a.recovered).length || 0)
const viewer = computed(() =>
  [team.value.id, state.value.me.id, state.value.role, state.value.me.operator].join('/'),
)
const queryKey = () =>
  JSON.stringify([viewer.value, tab.value, days.value, from.value, to.value, target.value, search.value])
const invalidPeriod = computed(() => !days.value && (!from.value || !to.value || to.value < from.value))
const exportWhy = computed(() =>
  loading.value || ui.pending
    ? '正在加载，请等待统计完成'
    : invalidPeriod.value
      ? '请补全日期范围并核对起止顺序后导出'
      : failed.value || !data.value
        ? '统计暂不可用，请刷新后导出'
        : '',
)
function period() {
  if (days.value) return { days: days.value }
  if (invalidPeriod.value) throw Error('请核对统计开始和结束日期')
  return { from: Date.parse(from.value + 'T00:00:00'), to: Date.parse(to.value + 'T23:59:59.999') + 1 }
}
let seq = 0
async function load() {
  const n = ++seq,
    id = team.value.id,
    identity = viewer.value,
    requested = { ...search.value }
  loading.value = true
  failed.value = false
  const result = await attempt(async () => {
    const time = reportTab.value ? period() : { days: 7 }
    const [summary, settings, teams, applications] = await Promise.all([
      requestBilling<Report>({ op: 'report', team: id, ...time, ...requested }),
      requestBilling<Panel>({
        op: 'panel',
        team: id,
        root: task.value,
        section: tab.value === 'audit' ? 'audit' : 'basic',
      }),
      tab.value === 'platform'
        ? requestBilling<PlatformRow[]>({ op: 'platform', team: id, ...time })
        : Promise.resolve([]),
      tab.value === 'platform'
        ? requestBilling<{ team: string; requests: PlatformRow['requests'] }[]>({
            op: 'platform.requests',
            team: id,
          })
        : Promise.resolve([]),
    ])
    return {
      summary,
      settings,
      teams: teams.map((t) => ({
        ...t,
        requests: applications.find((g) => g.team === t.id)?.requests || [],
      })),
    }
  })
  if (n !== seq || viewer.value !== identity) return
  loading.value = false
  failed.value = !result
  data.value = result?.summary
  applied.value = requested
  panel.value = result?.settings
  platform.value = result?.teams || []
}
onMounted(load)
onBeforeUnmount(() => {
  seq++
})
watch(viewer, () => {
  data.value = undefined
  panel.value = undefined
  platform.value = []
  dialog.value = undefined
  task.value = target.value = ''
  search.value = emptyFilters()
  void load()
})
watch([tab, task], load)
watch(days, () => {
  if (days.value) void load()
})
const open: Dialog = (op, initial = {}) => {
  dialog.value = { ...initial, op }
}
const drill: Drill = (key, id) => {
  search.value = { ...applied.value, call: '', [key]: id }
  if (key === 'staffCase') search.value.root = ''
  if (tab.value !== 'ledger') section('ledger')
  else void load()
}
const commit: Commit = async (payload) => {
  const id = team.value.id
  const result = await attempt(async () => {
    const response = await requestBilling<{ unmatched: number; duplicates: number }>({ team: id, ...payload })
    toast(
      payload.op === 'invoice.import'
        ? '已核对，待匹配 ' + response.unmatched + ' 笔，重复 ' + response.duplicates + ' 笔'
        : '已保存处理结果',
    )
    return true
  })
  if (!result) return false
  if (team.value.id === id) {
    if (payload.op.startsWith('limit.')) await attempt(() => refresh(id))
    await load()
  }
  return true
}
function download() {
  if (exportWhy.value) return
  const before = seq,
    key = queryKey()
  void attempt(async () => {
    if (tab.value === 'platform') {
      const value = await requestBilling<PlatformRow[]>({
        team: team.value.id,
        op: 'platform.export',
        target: target.value,
        ...period(),
      })
      if (seq === before && key === queryKey()) csv('Mira 跨团队用量', overviewCsv(value))
    } else {
      const value = await requestBilling<Report>({
        team: team.value.id,
        op: 'export',
        ...period(),
        ...search.value,
      })
      if (seq !== before || key !== queryKey()) return
      data.value = value
      applied.value = { ...search.value }
      csv('Mira 用量明细-' + team.value.name, billingCsv(value))
    }
  })
}
function clear() {
  search.value = emptyFilters()
  target.value = ''
  days.value = 7
  void load()
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>用量与预算</h1>
      <p>{{ admin ? '跟踪团队消耗，分配额度并核对任务费用。' : '查看本人用量、费用与额度申请。' }}</p>
    </div>
    <div class="row wrap">
      <Btn class="ico" tip="刷新统计" @click="load"><RefreshCw /></Btn>
      <Btn v-if="reportTab" class="secondary" :why="exportWhy" @click="download"><Download />导出 CSV</Btn>
    </div>
  </header>
  <div class="billing stack">
    <div class="tabs slim">
      <button
        v-for="k in tabs"
        :key="k"
        :class="{ active: k === tab }"
        :aria-pressed="k === tab"
        @click="section(k)"
      >
        {{ labels[k] }}<span v-if="k === 'alerts' && alerts">{{ alerts }}</span>
      </button>
    </div>
    <div class="filter-set" v-if="reportTab">
      <select v-model.number="days" aria-label="统计区间">
        <option :value="1">今天</option>
        <option v-for="v in [7, 14, 30, 90]" :value="v">近 {{ v }} 天</option>
        <option :value="0">自定义日期</option>
      </select>
      <template v-if="!days"
        ><input type="date" v-model="from" aria-label="开始日期" /><input
          type="date"
          v-model="to"
          aria-label="结束日期"
      /></template>
      <select v-if="tab === 'platform'" v-model="target" aria-label="按团队筛选">
        <option value="">全部团队</option>
        <option v-for="t in platform" :value="t.id">{{ t.name }}</option>
      </select>
      <template v-else>
        <select v-model="search.agent" aria-label="按 Agent 筛选" @change="load">
          <option value="">全部 Agent</option>
          <option v-for="a in team.agents" :value="a.id">{{ a.draft.name }}</option>
        </select>
        <select v-model="search.model" aria-label="按模型筛选" @change="load">
          <option value="">全部模型</option>
          <option v-for="m in state.providers" :value="m.id">{{ m.name }}</option>
        </select>
        <select v-if="admin" v-model="search.user" aria-label="按成员筛选" @change="load">
          <option value="">全部成员</option>
          <option v-for="m in team.members.filter((m) => !m.digital)" :value="m.id">
            {{ m.name }} · {{ m.id.slice(-5) }}
          </option>
        </select>
        <select v-if="admin" v-model="search.employee" aria-label="按数字员工筛选" @change="load">
          <option value="">全部数字员工</option>
          <option v-for="m in team.members.filter((m) => m.digital)" :value="m.id">
            {{ m.name }} · {{ m.staffCode }}
          </option>
        </select>
        <template v-if="tab === 'ledger' || search.root || search.staffCase || search.call">
          <input
            v-model.trim="search.staffCase"
            placeholder="事项编号"
            aria-label="事项编号"
            @keyup.enter="load"
          />
          <input
            v-model.trim="search.root"
            placeholder="根任务编号"
            aria-label="根任务编号"
            @keyup.enter="load"
          />
          <input
            v-model.trim="search.call"
            placeholder="调用编号"
            aria-label="调用编号"
            @keyup.enter="load"
          />
        </template>
      </template>
      <button
        v-if="!days || tab === 'ledger' || search.root || search.staffCase || search.call"
        class="secondary sm"
        @click="load"
      >
        查询
      </button>
      <button class="text-btn" @click="clear">重置筛选</button>
    </div>
    <p v-if="failed" role="alert" class="info">
      统计加载失败，请核对范围或刷新后重试。 <button class="text-btn" @click="load">重新加载</button>
    </p>
    <p v-else-if="loading && !data" class="hint" role="status">正在汇总用量…</p>
    <template v-if="data && panel">
      <div
        v-if="['overview', 'ledger'].includes(tab) && (data.totals.unpriced || data.totals.pending)"
        class="info"
      >
        有 {{ data.totals.unpriced }} 笔未计价、{{ data.totals.pending }} 笔待核对，合计仅含已知金额。
        <button class="text-btn" @click="section('budget')">查看计价设置</button>
        <button v-if="state.me.operator" class="text-btn" @click="go('connections/' + team.id)">
          补录模型价格
        </button>
      </div>
      <BillingSummary v-if="tab === 'overview'" :data="data" :drill="drill" />
      <BillingLedger
        v-else-if="tab === 'ledger'"
        :data="data"
        :panel="panel"
        :drill="drill"
        :open="open"
        :open-log="openLog"
      />
      <BillingOperations
        @refresh="load"
        v-else-if="['monitor', 'analysis', 'audit'].includes(tab)"
        :tab="tab"
        :data="data"
        :panel="panel"
        :drill="drill"
        :open="open"
        :open-log="openLog"
      />
      <BillingControls
        v-else
        :tab="tab"
        :panel="panel"
        :open="open"
        :platform="selected"
        :root="task"
        :focus="focus"
        @section="section"
        @task="task = $event"
      />
      <BillingDialog
        v-if="dialog"
        :initial="dialog"
        :panel="panel"
        :commit="commit"
        @close="dialog = undefined"
      />
    </template>
  </div>
</template>
<style>
.billing {
  min-width: 0;
  font-variant-numeric: tabular-nums;
}
.billing .filter-set input {
  width: min(156px, 100%);
}
.billing .bill-scroll {
  max-width: 100%;
  overflow: auto;
}
.billing table {
  width: 100%;
  text-align: right;
  border-collapse: collapse;
  font-size: 13px;
}
.billing td,
.billing th {
  padding: 12px 10px;
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
}
.billing th {
  color: var(--soft);
  background: #f8f9fc;
  font-weight: 500;
}
.billing td:first-child,
.billing th:first-child {
  text-align: left;
}
.billing .bill-detail,
.billing .bill-entry {
  border-top: 1px solid var(--line);
  padding-top: 14px;
}
.billing .bill-detail summary {
  cursor: pointer;
  line-height: 1.8;
  overflow-wrap: anywhere;
}
.billing .bill-detail summary small {
  display: block;
  color: var(--soft);
  margin: 3px 0 0 18px;
}
.billing .bill-detail[open] > div {
  margin-top: 12px;
  padding: 14px;
  background: var(--muted);
  border-radius: 10px;
  overflow-wrap: anywhere;
}
.billing .bill-meter {
  height: 7px;
  border-radius: 10px;
  overflow: hidden;
  background: #eff0f7;
}
.billing .bill-meter i {
  height: 100%;
  display: block;
  background: #8873ef;
  border-radius: 10px;
}
.billing .bill-meter .warn {
  background: #e99c34;
}
.billing .focused {
  border-left: 3px solid var(--purple);
  padding-left: 12px;
}
.billing .text-btn {
  overflow-wrap: anywhere;
  white-space: normal;
}
@media (max-width: 680px) {
  .billing .filter-set > input,
  .billing .filter-set > select {
    min-width: 0;
    flex: 1 1 124px;
  }
  .billing .web-card strong {
    overflow-wrap: anywhere;
  }
  .billing .bill-detail[open] > div {
    padding: 10px;
  }
}
</style>
