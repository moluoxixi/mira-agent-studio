<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronRight, Download, RefreshCw, Search, SlidersHorizontal } from '@lucide/vue'
import { requestLogs } from './api'
import { admin } from '../../../permissions/access'
import { attempt, toast } from '../../../composables/useUi'
import { current, go } from '../../../router/navigation'
import { dateTime } from '../../../utils/time'
import { refresh } from '../../../composables/useWorkspace'
import { state, team } from '../../../composables/useSession'
import { csv } from '../../../utils/files/download'
import {
  logKinds,
  logStatuses,
  logStatusText,
  logComponents,
  logPurposes,
  logCsv,
  signalLabels,
  type LogFilter,
  type LogPage,
  type LogRow,
  type LogSignal,
} from '@mira/domain/logs'
import Empty from '../../../components/Empty/index.vue'
import LogDetails from './components/LogDetails/index.vue'
import LogRetention from './components/LogRetention/index.vue'

const space = team.value.id
const scope = ref(space)
const route = current.value.split('/')
function decode(s = '') {
  try {
    return decodeURIComponent(s)
  } catch {
    return ''
  }
}
const id = decode(route[1]?.split('?')[0])
const params = new URLSearchParams(current.value.split('?')[1] || route[3] || '')
const start: LogFilter = { id, scope: 'all' }
for (const key of [
  'q',
  'person',
  'staff',
  'agent',
  'model',
  'tool',
  'library',
  'source',
  'exception',
  'batch',
] as const) {
  const value = params.get(key)
  if (value) start[key] = value
}
if (params.get('kind')) start.kind = params.get('kind') as LogFilter['kind']
if (params.get('status')) start.status = params.get('status') as LogFilter['status']
if (params.get('scope')) start.scope = params.get('scope') as LogFilter['scope']
for (const k of ['from', 'to'] as const) if (params.get(k)) start[k] = Number(params.get(k))
const asDate = (n?: number) =>
  n && Number.isSafeInteger(n) && n < 8640000000000000
    ? new Date(n - new Date(n).getTimezoneOffset() * 60000).toISOString().slice(0, 10)
    : ''
const from = ref(asDate(start.from)),
  to = ref(asDate(start.to))
const more = ref(!!params.toString())
const draft = ref<LogFilter>({ ...start }),
  applied = ref<LogFilter>({ ...start })
const result = ref<LogPage>()
const detail = ref<LogRow>()
const tab = ref<'events' | 'signals' | 'archive'>('events')
const loading = ref(false)
const exporting = ref(false)
const signals = ref<LogSignal[]>([])
const hours = ref(24)
const size = 40
const busy = computed(() =>
  loading.value ? '正在读取，加载完成后可继续' : exporting.value ? '正在导出，下载完成后可继续' : '',
)
const reason = computed(
  () => busy.value || (!result.value?.total ? '当前没有可见记录，请调整条件后再导出' : ''),
)
const restricted = computed(() =>
  from.value && to.value && from.value > to.value ? '开始日期应早于或等于结束日期' : '',
)
const description = computed(() =>
  applied.value.id ? '按编号查看从早到晚的事件' : '按时间倒序，点击事件可查看详情',
)
const names = computed(() => new Map(team.value.members.map((m) => [m.id, m.name])))
const agents = computed(() => new Map(team.value.agents.map((a) => [a.id, a.draft.name])))
const timestamp = (n: number) => dateTime(n) + ':' + String(new Date(n).getSeconds()).padStart(2, '0')
const describe = (e: LogRow) =>
  [
    e.purpose && logPurposes[e.purpose],
    e.staffCode,
    e.agent && (agents.value.get(e.agent) || e.agent),
    e.model,
    e.tool,
    e.code,
  ]
    .filter(Boolean)
    .join(' · ')
const actor = (e: LogRow) => (e.actor ? names.value.get(e.actor) || e.actor : e.staffCode || '—')
const fields = {
  staff: '工号或员工编号',
  tool: '工具编号',
  library: '知识库编号',
  source: '组件标识',
  exception: '异常类型或错误码',
}
let seq = 0
let closed = false
onBeforeUnmount(() => {
  closed = true
  seq++
})
async function open(e: LogRow) {
  if (busy.value) return
  const n = ++seq
  loading.value = true
  const value = await attempt(() =>
    requestLogs<LogRow>({
      team: space,
      op: 'detail',
      id: e.id,
      filter: applied.value,
      anchor: result.value?.anchor,
    }),
  )
  if (n !== seq || closed) return
  detail.value = value
  loading.value = false
  if (!value) result.value = undefined
}
async function load(offset = 0, anchor?: number, auto = false) {
  const n = ++seq
  detail.value = undefined
  loading.value = true
  result.value = undefined
  const page = await attempt(() =>
    requestLogs<LogPage>({
      team: space,
      op: applied.value.id ? 'timeline' : 'list',
      filter: applied.value,
      size,
      offset,
      anchor,
    }),
  )
  if (n !== seq || closed) return
  result.value = page
  loading.value = false
  if (auto && page?.items.length) {
    const selected =
      page.items.find((v) => v.id === applied.value.id) ||
      page.items.find((v) => v.kind !== 'audit' && v.call === applied.value.id)
    if (selected || page.total === 1) await open(selected || page.items[0])
  }
}
async function changeTeam() {
  if (scope.value === space) return
  const wanted = scope.value
  const ok = await attempt(async () => {
    await refresh(wanted)
    return true
  })
  if (ok) {
    localStorage.miraTeam = wanted
    go('logs', true)
  } else scope.value = space
}
function apply() {
  if (restricted.value || busy.value) return
  applied.value = {
    ...draft.value,
    from:
      from.value === asDate(applied.value.from)
        ? applied.value.from
        : from.value
          ? new Date(from.value + 'T00:00:00').getTime()
          : undefined,
    to:
      to.value === asDate(applied.value.to)
        ? applied.value.to
        : to.value
          ? new Date(to.value + 'T23:59:59.999').getTime()
          : undefined,
  }
  void load()
}
function reset(filter: LogFilter = { scope: 'all' }) {
  draft.value = { ...filter }
  from.value = to.value = ''
  applied.value = { ...filter }
  more.value = false
  tab.value = 'events'
  void load()
}
function find(key: string) {
  reset({ scope: 'all', id: key })
}
async function download() {
  if (reason.value) return
  exporting.value = true
  const before = seq
  await attempt(async () => {
    const data = await requestLogs<LogPage>({
      team: space,
      op: 'export',
      filter: applied.value,
      anchor: result.value?.anchor,
    })
    if (closed || before !== seq || team.value.id !== space) return
    if (!data.items.length) throw Error('当前权限范围内没有可导出的记录')
    csv('Mira 日志中心', logCsv(data.items, timestamp))
    toast('已导出 ' + data.items.length + ' 条记录')
  })
  exporting.value = false
}
async function loadSignals() {
  const n = ++seq
  loading.value = true
  signals.value = []
  const items = await attempt(() =>
    requestLogs<LogSignal[]>({ team: space, op: 'signals', since: Date.now() - hours.value * 3600000 }),
  )
  if (n !== seq || closed) return
  signals.value = items || []
  loading.value = false
}
function select(view: typeof tab.value) {
  tab.value = view
  detail.value = undefined
  if (view === 'signals') void loadSignals()
  else if (view === 'events') void load()
  else {
    seq++
    loading.value = false
  }
}
onMounted(() => load(0, undefined, true))
watch(
  () =>
    JSON.stringify([
      state.value.role,
      team.value.members.map((m) => [m.id, m.role, m.access]),
      team.value.services.map((s) => [s.id, s.enabled, s.allowed, s.knowledgeRevision, s.knowledgeAccess]),
      team.value.agents.map((a) => [a.id, a.live, a.revoked]),
    ]),
  () => {
    if (closed || space !== team.value.id) return
    detail.value = undefined
    signals.value = []
    result.value = undefined
    select('events')
  },
)
</script>

<template>
  <header class="page-head web-header">
    <div>
      <h1>日志中心</h1>
      <p>查看当前授权范围内的运行、调用与操作记录</p>
    </div>
    <div class="row wrap controls">
      <select class="auto team" aria-label="选择日志团队" v-model="scope" @change="changeTeam">
        <option v-for="t in state.me.teams" :key="t.id" :value="t.id">{{ t.name }}</option>
      </select>
      <template v-if="tab === 'events'">
        <Btn class="secondary" :why="reason" @click="download"
          ><Download />{{ exporting ? '导出中…' : '导出 CSV' }}</Btn
        >
        <Btn class="ico" aria-label="刷新记录" :why="busy" @click="load()"><RefreshCw /></Btn>
      </template>
    </div>
  </header>
  <nav class="tabs slim log-tabs" aria-label="日志功能" v-if="admin">
    <button :class="{ active: tab === 'events' }" @click="select('events')">事件检索</button>
    <button :class="{ active: tab === 'signals' }" @click="select('signals')">异常线索</button>
    <button :class="{ active: tab === 'archive' }" @click="select('archive')">保留与归档</button>
  </nav>
  <LogRetention v-if="tab === 'archive' && admin" @history="(batch) => reset({ batch, scope: 'archive' })" />
  <template v-else-if="tab === 'signals' && admin">
    <div class="tool-row flexible">
      <div>
        <h3>异常来源</h3>
        <p class="hint">按组件和异常类型汇总。前往运营告警查看责任人及处置进度。</p>
      </div>
      <div class="row wrap">
        <select class="auto" aria-label="异常时段" v-model="hours" @change="loadSignals">
          <option v-for="n in [1, 6, 24, 168]" :value="n">近 {{ n }} 小时</option>
        </select>
        <Btn class="ico" :why="busy" aria-label="刷新异常" @click="loadSignals"><RefreshCw /></Btn>
        <button class="secondary" @click="go('usage/alerts')">运营告警</button>
      </div>
    </div>
    <section v-if="signals.length" class="web-list">
      <div class="entry row wrap" v-for="s in signals" :key="s.id">
        <div class="grow">
          <h4>{{ signalLabels[s.type] }} · {{ logComponents[s.source] || s.source }}</h4>
          <p>
            {{
              s.type === 'collection'
                ? '丢弃 ' + s.count + ' 条'
                : s.count + ' / ' + s.total + ' 次 · ' + (s.rate * 100).toFixed(1) + '%'
            }}
          </p>
          <p class="hint">
            {{ timestamp(s.from) }} 至 {{ timestamp(s.to) }}
            {{ s.recoveredAt ? ' · ' + timestamp(s.recoveredAt) + ' 已恢复' : '' }}
          </p>
        </div>
        <button class="text-btn" @click="find(s.event)">查看事件 <ChevronRight /></button>
      </div>
    </section>
    <Empty v-else-if="!loading" title="所选时段没有异常" detail="可选择更早的时段查看历史异常。" />
    <p v-else class="hint">正在读取异常…</p>
  </template>
  <template v-else>
    <section
      class="web-card query"
      @keydown.enter="($event.target as HTMLElement).tagName === 'INPUT' && apply()"
    >
      <div class="basic">
        <label class="search"
          ><Search /><input
            aria-label="日志关键词"
            maxlength="180"
            v-model.trim="draft.q"
            placeholder="搜索任务、调用、追踪编号或动作"
        /></label>
        <select aria-label="日志类别" v-model="draft.kind">
          <option :value="undefined">全部类别</option>
          <option v-for="(name, k) in logKinds" :value="k">{{ name }}</option>
        </select>
        <select aria-label="事件状态" v-model="draft.status">
          <option :value="undefined">全部状态</option>
          <option v-for="(name, k) in logStatuses" :value="k">{{ name }}</option>
        </select>
        <div class="row wrap">
          <button class="secondary" :aria-expanded="more" @click="more = !more">
            <SlidersHorizontal />{{ more ? '收起' : '更多条件' }}
          </button>
          <Btn class="primary" :why="busy || restricted" @click="apply">检索</Btn>
          <button class="text-btn" @click="reset()">重置</button>
        </div>
      </div>
      <div v-if="more" class="advanced">
        <label class="field"><span>开始日期</span><input type="date" v-model="from" /></label>
        <label class="field"><span>结束日期</span><input type="date" v-model="to" /></label>
        <label class="field"
          ><span>存放位置</span>
          <select v-model="draft.scope">
            <option value="all">在线及归档</option>
            <option value="online">仅在线</option>
            <option value="archive">仅归档</option>
          </select>
        </label>
        <label class="field"
          ><span>人员</span>
          <select v-model="draft.person">
            <option :value="undefined">全部可见人员</option>
            <option v-for="m in team.members" :value="m.id">{{ m.name }}</option>
          </select>
        </label>
        <label class="field"
          ><span>Agent</span>
          <select v-model="draft.agent">
            <option :value="undefined">全部 Agent</option>
            <option v-for="a in team.agents" :value="a.id">{{ a.draft.name }}</option>
          </select>
        </label>
        <label class="field"
          ><span>模型</span>
          <select v-model="draft.model">
            <option :value="undefined">全部模型</option>
            <option v-for="m in state.providers" :value="m.id">{{ m.name }}</option>
          </select>
        </label>
        <label class="field" v-for="(label, key) in fields" :key="key"
          ><span>{{ label }}</span
          ><input
            v-model.trim="draft[key]"
            :placeholder="key === 'exception' ? '如 timeout 或 RUN_ERROR' : '填写完整编号或标识'"
            maxlength="180"
        /></label>
        <label class="field"
          ><span>精确编号 / 时间线</span
          ><input v-model.trim="draft.id" placeholder="任务、事项、操作或事件编号" maxlength="160"
        /></label>
      </div>
    </section>
    <div class="row wrap context" v-if="applied.id || applied.batch">
      <strong>{{ applied.batch ? '归档批次' : '关联时间线' }} · {{ applied.id || applied.batch }}</strong>
      <button class="text-btn" @click="reset()">返回全部事件</button>
    </div>
    <div class="row wrap summary" role="status">
      <template v-if="result">
        <span
          >共 <b>{{ result.total }}</b> 条</span
        >
        <span
          >异常 <b>{{ result.failures }}</b></span
        >
        <span
          >模型调用 <b>{{ result.calls }}</b> 次，正式回答 <b>{{ result.answers }}</b> 次</span
        >
        <span v-if="result.archived">归档 {{ result.archived }} 条</span>
        <span class="grow"></span>
        <span class="hint">{{ description }}</span>
      </template>
      <span v-else>{{ loading ? '正在读取…' : '读取未完成，请刷新重试' }}</span>
    </div>
    <section v-if="result?.items.length" class="entries" aria-label="事件列表">
      <div class="columns headings" aria-hidden="true">
        <span>发生时间</span><span>类别与动作</span><span>状态</span><span>组件 / 操作人</span
        ><span>耗时</span>
      </div>
      <button
        class="columns event"
        v-for="e in result.items"
        :key="e.id"
        @click="open(e)"
        :aria-label="'查看' + e.action + '详情 ' + e.id"
      >
        <span class="time">{{ timestamp(e.at) }}<small v-if="e.archived">归档</small></span>
        <span class="title">
          <strong>{{ logKinds[e.kind] }}{{ e.action === logKinds[e.kind] ? '' : ' · ' + e.action }}</strong>
          <small>{{ describe(e) || e.root || e.call || e.id }}</small>
        </span>
        <span :class="['status', e.level]">{{ logStatusText(e) }}</span>
        <span class="person"
          >{{ logComponents[e.source] || e.source }}<small>{{ actor(e) }}</small></span
        >
        <span class="duration">{{ e.ms }} ms</span><ChevronRight class="arrow" :size="16" />
      </button>
    </section>
    <Empty
      v-else-if="result"
      title="没有匹配的可见日志"
      detail="请检查编号、时段和当前团队，或重置筛选条件。"
    />
    <div v-if="result && result.total > size" class="row wrap pages">
      <span class="grow hint">第 {{ result.offset + 1 }}–{{ result.offset + result.items.length }} 条</span>
      <Btn
        class="secondary sm"
        :why="busy || (!result.offset ? '当前是第一页，翻到后页可返回' : '')"
        @click="load(result.offset - size, result.anchor)"
        >上一页</Btn
      >
      <Btn
        class="secondary sm"
        :why="busy || (result.offset + size >= result.total ? '已到最后一页，范围内有更多记录时可继续' : '')"
        @click="load(result.offset + size, result.anchor)"
        >下一页</Btn
      >
    </div>
    <LogDetails
      v-if="detail"
      :item="detail"
      :filter="applied"
      @close="detail = undefined"
      @find="find"
      @changed="load()"
    />
  </template>
</template>
<style scoped>
.page-head.web-header {
  margin-bottom: 25px;
}
.log-tabs {
  margin: 0 0 18px;
}
.controls .team {
  max-width: min(100%, 230px);
}
.query {
  padding: 16px;
  background: #fafbfe;
}
.basic,
.advanced {
  display: grid;
  gap: 12px;
  align-items: center;
}
.basic {
  grid-template-columns: minmax(210px, 1fr) repeat(2, minmax(120px, 14%)) auto;
}
.basic .search {
  height: 41px;
  width: 100%;
  min-width: 0;
}
.advanced {
  grid-template-columns: repeat(auto-fit, minmax(min(192px, 100%), 1fr));
  margin-top: 16px;
}
.advanced input {
  max-width: 100%;
  height: 41px;
}
.context {
  margin-top: 18px;
  overflow-wrap: anywhere;
}
.summary {
  margin: 18px 0 12px;
  color: var(--text);
  font-size: 13px;
  gap: 8px 18px;
}
.summary b {
  color: var(--ink);
}
.entries {
  border: 1px solid var(--line);
  border-radius: 14px;
  overflow: hidden;
}
.columns {
  display: grid;
  grid-template-columns: 156px minmax(0, 1.65fr) minmax(72px, 0.7fr) minmax(0, 1fr) minmax(65px, 0.6fr) 16px;
  gap: 12px;
  width: 100%;
  padding: 14px 16px;
  text-align: left;
  align-items: center;
  color: var(--text);
  font-size: 13px;
}
.headings {
  background: #f8f9fc;
  color: var(--soft);
  font-weight: 500;
}
.event {
  border-top: 1px solid var(--line);
  white-space: normal;
  overflow-wrap: anywhere;
  justify-items: start;
}
.event:hover,
.event:focus-visible {
  background: #f9f8ff;
}
.event span {
  min-width: 0;
  max-width: 100%;
}
.time,
.duration {
  font-variant-numeric: tabular-nums;
  font-size: 12px;
}
.event strong {
  color: var(--ink);
  font-size: 14px;
}
.event small {
  display: block;
  color: var(--soft);
  font-size: 12px;
  margin-top: 3px;
}
.status {
  border-radius: 6px;
  background: var(--muted);
  padding: 3px 8px;
  font-size: 12px;
}
.status.error {
  background: #fff0f2;
  color: #b62f44;
}
.status.warn {
  background: #fff5e2;
  color: #905b05;
}
.arrow {
  color: var(--dim);
}
.pages {
  margin-top: 18px;
}
@media (max-width: 1140px) {
  .basic {
    grid-template-columns: 1fr 1fr;
  }
  .basic .search {
    grid-column: 1/-1;
  }
  .basic .row {
    grid-column: 1/-1;
  }
}
@media (max-width: 960px) {
  .headings {
    display: none;
  }
  .event:first-of-type {
    border-top: none;
  }
  .event {
    grid-template-columns: minmax(0, 1fr) minmax(0, 32%) 16px;
    grid-template-areas: 'title status arrow' 'who ms arrow' 'time time arrow';
    gap: 8px;
    padding: 14px;
  }
  .title {
    grid-area: title;
  }
  .time {
    grid-area: time;
    color: var(--soft);
  }
  .status {
    grid-area: status;
    justify-self: end;
  }
  .duration {
    grid-area: ms;
    justify-self: end;
  }
  .person {
    grid-area: who;
  }
  .arrow {
    grid-area: arrow;
  }
  .event .person small,
  .event .time small {
    display: inline;
    margin-left: 8px;
  }
  .summary .grow {
    display: none;
  }
  .summary .hint {
    width: 100%;
  }
}
@media (max-width: 600px) {
  .controls {
    width: 100%;
  }
  .controls .team {
    min-width: 0;
    max-width: none;
    width: 0;
    flex: 1;
  }
  .controls .secondary {
    padding-inline: 10px;
  }
  .query {
    padding: 12px;
  }
  .basic {
    gap: 10px;
  }
  .advanced {
    grid-template-columns: minmax(0, 1fr);
  }
  .summary {
    gap: 6px 12px;
  }
  .status {
    padding: 3px 5px;
  }
  .event .person small {
    display: block;
    margin: 3px 0 0;
  }
}
</style>
