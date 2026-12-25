<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { Search, RefreshCw, ThumbsUp, ThumbsDown, ChevronDown } from '@lucide/vue'
import { csv } from '../../../utils/files/download'
import { page, go, current } from '../../../router/navigation'
import { team } from '../../../composables/useSession'
import { edit } from '../../../permissions/access'
import { dateTime } from '../../../utils/time'
import { attempt, toast, intoClipboard } from '../../../composables/useUi'
import { requestRecords } from './api'
import type { Run, Audit } from '@mira/domain/types'
import { sandboxNames } from '@mira/domain/execution'
import Empty from '../../../components/Empty/index.vue'
const runs = page.value === 'runs',
  query = ref(runs ? current.value.split('/')[1] || '' : ''),
  status = ref('全部'),
  expanded = ref(query.value)
const isolation = {
  creating: '创建中',
  active: '运行中',
  released: '已回收',
  'cleanup-pending': '回收待核实',
  failed: '启动失败',
}
const names = { waiting: '等待处理', done: '成功', running: '运行中', cancelled: '已停止', error: '失败' }
type RecordPage = { items: (Run | Audit)[]; anchor: number; offset: number; total: number }
const pageSize = 50,
  space = team.value.id
const result = ref<RecordPage>(),
  days = ref(0),
  loading = ref(false),
  exporting = ref(false)
const logs = computed(() => (result.value?.items || []) as Run[])
const changes = computed(() => (result.value?.items || []) as Audit[])
const params = computed(() => ({
  op: runs ? 'runs' : 'changes',
  team: space,
  q: query.value.trim(),
  days: days.value,
  status: Object.entries(names).find(([, name]) => name === status.value)?.[0],
}))
const why = computed(() => (exporting.value ? '正在导出，请稍候' : loading.value ? '正在加载，请稍候' : ''))
function writeRows(entries: (Run | Audit)[]) {
  if (runs)
    csv('Mira 运行记录', [
      [
        '时间',
        '运行编号',
        '链路',
        '父任务',
        '任务 ID',
        '员工事项编号',
        '交办人 ID',
        'Agent',
        '运行人',
        '模型',
        '状态',
        '输入',
        '输出',
        '总 Token',
        '费用',
        '耗时 ms',
        '隔离方式',
        '工作区',
        '回收状态',
        '策略检查',
        '运行环境',
        '环境版本',
        '执行程序',
        '执行程序版本',
        '本次模型轮数',
        '执行程序完成',
        '重启后核对回收',
        'OTLP 追踪 ID',
        '评价',
        '错误',
      ],
      ...(entries as Run[]).map((r) => [
        dateTime(r.at),
        r.id,
        r.trace,
        r.parent,
        r.job,
        r.staffCase,
        r.commissionedBy,
        r.agent,
        r.by,
        r.model,
        names[r.status],
        r.inputTokens,
        r.outputTokens,
        r.tokens,
        r.cost,
        r.ms,
        r.isolation && (r.isolation.provider || '独立工作区'),
        r.isolation?.worker,
        r.isolation && isolation[r.isolation.state],
        r.isolation?.policyChecked ? '通过' : '',
        r.isolation?.environment,
        r.isolation?.revision,
        r.isolation?.engine,
        r.isolation?.engineVersion,
        r.isolation?.rounds,
        r.isolation?.harnessCompleted ? '是' : '',
        r.isolation?.recovered ? '是' : '',
        r.telemetryId,
        r.rating,
        r.error,
      ]),
    ])
  else
    csv('Mira 变更日志', [
      ['时间', '操作人', '操作', '对象', '说明'],
      ...(entries as Audit[]).map((a) => [dateTime(a.at), a.by, a.action, a.target, a.detail]),
    ])
}
let timer: number,
  seq = 0,
  closed = false
async function read(offset = 0, anchor?: number, quiet = false) {
  clearTimeout(timer)
  const n = ++seq
  if (!quiet) loading.value = true
  try {
    const answer = await requestRecords<RecordPage>({ ...params.value, size: pageSize, offset, anchor })
    if (closed || n !== seq) return
    result.value = answer
    const updating = runs && logs.value.some((r) => r.status === 'running')
    if (updating || (offset === 0 && anchor === undefined))
      timer = window.setTimeout(
        () => read(offset, anchor, true),
        document.hidden ? 30000 : updating ? 1500 : 12000,
      )
  } catch (e) {
    if (!closed && n === seq) {
      result.value = undefined
      toast((e as Error).message, true)
    }
  } finally {
    if (n === seq) loading.value = false
  }
}
async function exportRows() {
  if (why.value || !result.value) return
  const request = { ...params.value, anchor: result.value.anchor, size: 300 }
  exporting.value = true
  try {
    await attempt(async () => {
      const list: (Run | Audit)[] = []
      let total = 0
      do {
        const next = await requestRecords<RecordPage>({ ...request, offset: list.length })
        if (closed) return
        total = next.total
        if (!next.items.length) break
        list.push(...next.items)
      } while (list.length < total)
      if (!list.length) throw Error('当前筛选没有可导出的记录')
      writeRows(list)
      toast('已导出 ' + list.length + ' 条记录')
    })
  } finally {
    exporting.value = false
  }
}
function move(step: number) {
  if (!result.value) return
  expanded.value = ''
  void read(result.value.offset + step * pageSize, result.value.anchor)
  window.scrollTo(0, 0)
}
watch([status, query, days], () => {
  seq++
  loading.value = true
  expanded.value = ''
  clearTimeout(timer)
  timer = window.setTimeout(() => read(), 180)
})
onMounted(() => read())
onBeforeUnmount(() => {
  closed = true
  seq++
  clearTimeout(timer)
})
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>{{ runs ? '运行记录' : '变更日志' }}</h1>
      <p>
        {{ runs ? '按时间查看可见的运行记录，点击可展开调用链与用量' : '查阅团队的资源、成员及发布变更' }}
      </p>
    </div>
    <div class="row wrap">
      <button class="secondary" v-if="edit" @click="go(runs ? 'changes' : 'runs')">
        {{ runs ? '变更日志' : '运行记录' }}</button><Btn
        class="secondary"
        :why="why || (!result?.total ? '当前筛选没有记录，调整条件后可导出' : '')"
        @click="exportRows"
        >{{ exporting ? '导出中…' : '导出 CSV' }}</Btn
      >
      <Btn class="ico" @click="read()" :why="why" tip="刷新记录"><RefreshCw /></Btn>
    </div>
  </header>
  <div class="tool-row flexible">
    <div class="tabs" v-if="runs">
      <button
        v-for="s of ['全部', ...Object.values(names)]"
        :class="{ active: s === status }"
        @click="status = s"
      >
        {{ s }}
      </button>
    </div>
    <select class="auto" v-model="days" aria-label="记录时段">
      <option :value="0">全部时间</option>
      <option :value="1">今天</option>
      <option v-for="n in [7, 30, 90, 365]" :value="n">近 {{ n }} 天</option>
    </select>
    <label class="search"
      ><Search /><input
        v-model="query"
        maxlength="120"
        :placeholder="runs ? '搜索名称、运行或事项编号' : '搜索变更记录'"
    /></label>
  </div>
  <div class="records" v-if="runs ? logs.length : changes.length">
    <table v-if="runs">
      <thead>
        <tr>
          <th>Agent</th>
          <th>运行人</th>
          <th>状态</th>
          <th>用量</th>
          <th>耗时</th>
          <th>评价</th>
          <th>时间</th>
          <th />
        </tr>
      </thead>
      <tbody>
        <template v-for="r of logs" :key="r.id">
          <tr class="run" @click="expanded = expanded === r.id ? '' : r.id">
            <td class="run-name">
              <strong>{{ r.agent }}</strong>
              <p class="hint">{{ r.v ? '在线 v' + r.v : '草稿试跑' }}</p>
            </td>
            <td class="run-by">{{ r.by }}</td>
            <td class="run-status">
              <span class="state-dot" :class="{ live: r.status === 'done', off: r.status === 'error' }">{{
                names[r.status]
              }}</span>
            </td>
            <td class="run-usage">{{ r.tokens ? r.tokens + ' tokens' : '—' }}</td>
            <td class="run-duration">{{ r.ms ? (r.ms / 1000).toFixed(1) + ' s' : '—' }}</td>
            <td class="run-rating">
              <component
                v-if="r.rating"
                role="img"
                :aria-label="r.rating === 'good' ? '符合预期' : '不符合预期'"
                :is="r.rating === 'good' ? ThumbsUp : ThumbsDown"
                :class="r.rating === 'good' ? 'success' : 'danger-text'"
                :size="15"
              /><span v-else>—</span>
            </td>
            <td class="run-time">{{ dateTime(r.at) }}</td>
            <td class="run-toggle">
              <button class="ico" :aria-label="'运行详情 ' + r.agent" :aria-expanded="expanded === r.id">
                <ChevronDown />
              </button>
            </td>
          </tr>
          <tr v-if="expanded === r.id">
            <td colspan="8" class="detail-cell">
              <div class="summary-table">
                <div><span>运行编号</span>{{ r.id }}</div>
                <div><span>版本</span>{{ r.v ? '在线 v' + r.v : '草稿第 ' + r.rev + ' 次保存' }}</div>
                <div><span>模型</span>{{ r.model }}</div>
                <div v-if="r.isolation">
                  <span>独立工作区</span>
                  <template v-if="r.isolation.provider">
                    {{ sandboxNames[r.isolation.provider] }} ·
                  </template>
                  {{ isolation[r.isolation.state] }} {{ r.isolation.worker ? ' · ' + r.isolation.worker : ''
                  }}{{ r.isolation.recovered ? ' · 重启后已核对' : '' }}
                  {{ r.isolation.ms ? ' · ' + (r.isolation.ms / 1000).toFixed(1) + ' 秒' : '' }}
                </div>
                <div v-if="r.isolation?.policyChecked">
                  <span>隔离检查</span>通过 · 禁止外网 · 根目录只读 · 1 核 / 512 MiB
                </div>
                <div v-if="r.isolation?.engineVersion || r.isolation?.harnessCompleted">
                  <span>执行程序</span>{{ r.isolation.engine === 'codex' ? 'Codex' : 'DSH' }}
                  {{ r.isolation.engineVersion }}
                  <template v-if="r.isolation.environment">
                    · {{ r.isolation.environment }} v{{ r.isolation.revision }}</template
                  >
                  <template v-if="r.isolation.rounds"> · 本次 {{ r.isolation.rounds }} 轮</template>
                  {{
                    r.isolation.harnessCompleted ? ' · 已完成' : r.status === 'waiting' ? ' · 已保存进度' : ''
                  }}
                </div>
                <div v-if="r.trace">
                  <span>调用链</span><button class="text-btn" @click="query = r.trace">{{ r.trace }}</button>
                </div>
                <div v-if="r.telemetryId">
                  <span>OTLP 追踪</span
                  ><button
                    class="text-btn trace"
                    @click="intoClipboard(r.telemetryId)"
                    :aria-label="'复制追踪 ID ' + r.telemetryId"
                  >
                    {{ r.telemetryId }} · 复制
                  </button>
                </div>
                <div v-if="r.parent"><span>上级运行</span>{{ r.parent }}</div>
                <div v-if="r.job"><span>任务编号</span>{{ r.job }}</div>
                <div v-if="r.staffCase"><span>员工事项</span>{{ r.staffCase }}</div>
                <div v-if="r.commissionedBy">
                  <span>交办人</span
                  >{{ team.members.find((m) => m.id === r.commissionedBy)?.name || '已离开团队' }} ·
                  {{ r.commissionedBy }}
                </div>
                <div v-if="r.inputTokens !== undefined">
                  <span>Token</span>输入 {{ r.inputTokens }} · 输出 {{ r.outputTokens }} · ¥{{ r.cost || 0
                  }}{{ r.estimated ? '（估算）' : '' }}
                </div>
                <div v-if="r.steps?.length">
                  <span>阶段耗时</span>{{ r.steps.map((s) => s.label + ' ' + s.ms + ' ms').join(' / ') }}
                </div>
                <div><span>Skills</span>{{ r.skills.join('、') || '未使用' }}</div>
                <div><span>MCP</span>{{ r.mcp.join('、') || '未调用' }}</div>
                <div v-if="r.checkId">
                  <span>关键词检查</span
                  >{{ r.passed === undefined ? '未完成' : r.passed ? '通过' : '未通过' }}
                </div>
                <div v-if="r.error"><span>说明</span>{{ r.error }}</div>
              </div>
            </td>
          </tr>
        </template>
      </tbody>
    </table>
    <table v-else>
      <thead>
        <tr>
          <th>时间</th>
          <th>操作人</th>
          <th>操作</th>
          <th>对象</th>
          <th>说明</th>
        </tr>
      </thead>
      <tbody>
        <tr class="change" v-for="r in changes">
          <td class="change-time">{{ dateTime(r.at) }}</td>
          <td class="change-by">{{ r.by }}</td>
          <td class="change-action">{{ r.action }}</td>
          <td class="change-target">{{ r.target }}</td>
          <td class="change-detail">{{ r.detail || '—' }}</td>
        </tr>
      </tbody>
    </table>
  </div>
  <p class="muted" v-else-if="loading">加载记录中…</p>
  <Empty
    v-else
    title="暂无匹配的记录"
    :detail="runs ? '运行一个助手后，记录会出现在这里。' : '请更换搜索关键词。'"
  />
  <div v-if="result?.total" class="row wrap paging">
    <span class="hint grow"
      >第 {{ result.offset + 1 }}–{{ result.offset + result.items.length }} 条，共 {{ result.total }} 条</span
    >
    <template v-if="result.total > pageSize">
      <Btn
        class="secondary sm"
        :why="why || (!result.offset ? '已在第一页，翻至后页可返回' : '')"
        @click="move(-1)"
        >上一页</Btn
      >
      <Btn
        class="secondary sm"
        :why="
          why ||
          (result.offset + result.items.length >= result.total ? '已是最后一页，有更多记录后可翻页' : '')
        "
        @click="move(1)"
        >下一页</Btn
      >
    </template>
  </div>
</template>
<style scoped>
.trace {
  overflow-wrap: anywhere;
  white-space: normal;
  text-align: left;
  min-width: 0;
}
.paging {
  margin-top: 18px;
}
.records {
  border: 1px solid var(--line);
  border-radius: 14px;
  overflow: auto;
}
table {
  border-collapse: collapse;
  min-width: 750px;
  width: 100%;
  font-size: 13px;
}
th,
td {
  text-align: left;
  padding: 14px 15px;
  max-width: 210px;
  overflow-wrap: anywhere;
  color: var(--text);
}
th {
  font-weight: 500;
  background: #f8f9fc;
  color: var(--soft);
}
td {
  border-top: 1px solid var(--line);
}
td strong {
  color: var(--ink);
}
.run {
  cursor: pointer;
}
.run:hover {
  background: #fbfbfe;
}
.run-toggle button[aria-expanded='true'] svg {
  transform: rotate(180deg);
  color: var(--purple);
}
.detail-cell {
  background: #f9f9ff;
}
@media (max-width: 1000px) {
  .records table,
  .records tbody,
  .records tr,
  .records .detail-cell {
    display: block;
    min-width: 0;
    max-width: none;
  }
  .records thead {
    position: absolute;
    height: 1px;
    width: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .records tr + tr {
    border-top: 1px solid var(--line);
  }
  .records td {
    min-width: 0;
    max-width: none;
    padding: 0;
    border: 0;
    font-size: 12px;
  }
  .records .run,
  .records .change {
    display: grid;
    align-items: center;
    gap: 6px 12px;
    padding: 14px 16px;
  }
  .records .run {
    grid-template-columns: minmax(0, 1fr) minmax(auto, 34%) 28px;
    grid-template-areas: 'name status toggle' 'time who who' 'usage duration rating';
  }
  .records .run-name {
    grid-area: name;
    font-size: 14px;
  }
  .run-status {
    grid-area: status;
    text-align: right;
  }
  .run-toggle {
    grid-area: toggle;
    justify-self: center;
  }
  .run-by {
    grid-area: who;
    text-align: right;
  }
  .run-time {
    grid-area: time;
  }
  .run-usage {
    grid-area: usage;
  }
  .run-duration {
    grid-area: duration;
    text-align: right;
  }
  .run-rating {
    grid-area: rating;
    text-align: center;
    color: var(--soft);
  }
  .run-rating svg {
    vertical-align: middle;
  }
  .records .detail-cell {
    padding: 16px;
  }
  .summary-table > div {
    gap: 10px;
  }
  .summary-table > div > span {
    width: 5.3em;
  }
  .summary-table .text-btn {
    min-width: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .records .change {
    grid-template-columns: 1.2fr 1fr;
    grid-template-areas: 'action action' 'target target' 'detail detail' 'time who';
  }
  .records .change-action {
    grid-area: action;
    font-size: 14px;
    font-weight: 600;
    color: var(--ink);
  }
  .records .change-target {
    grid-area: target;
    font-size: 13px;
  }
  .change-detail {
    grid-area: detail;
  }
  .change-by {
    grid-area: who;
    text-align: right;
    color: var(--soft);
  }
  .change-time {
    grid-area: time;
    color: var(--soft);
  }
}
@media (max-width: 600px) {
  .page-head {
    flex-wrap: wrap;
  }
  .page-head p {
    max-width: 235px;
  }
  .tool-row .tabs {
    width: 100%;
    justify-content: space-between;
    gap: 6px;
  }
}
</style>
