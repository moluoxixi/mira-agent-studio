<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Download, RefreshCw } from '@lucide/vue'
import {
  scenarios,
  verdictNames,
  reportRows,
  percentage,
  type Evidence,
  type QualityBoard,
} from '@mira/domain/quality-report'
import { requestQuality } from './api'
import { team, state } from '../../../composables/useSession'
import { current } from '../../../router/navigation'
import { attempt, ui, toast } from '../../../composables/useUi'
import { edit } from '../../../permissions/access'
import { dateTime } from '../../../utils/time'
import { refresh } from '../../../composables/useWorkspace'
import { csv } from '../../../utils/files/download'
import Modal from '../../../components/Modal/index.vue'
import QualityBank from './components/QualityBank/index.vue'
import QualityCases from './components/QualityCases/index.vue'
import QualityReviews from './components/QualityReviews/index.vue'
import { InboxTarget } from '../../workbench/inbox/ui'
import { useInboxTarget } from '../../workbench/inbox/public'

const [, initial, itemId] = current.value.split('/')
const { target, missing, deny, viewer } = useInboxTarget(
  initial === 'feedback' || initial === 'review' ? itemId : '',
)
const tab = ref(
  initial === 'feedback'
    ? '问题反馈'
    : initial === 'review' && edit.value
      ? '抽查与评审'
      : initial && edit.value
        ? '题库与复测'
        : '质量报表',
)
const tabs = computed(() =>
  edit.value ? ['质量报表', '题库与复测', '问题反馈', '抽查与评审'] : ['质量报表', '问题反馈'],
)
const agent = ref(!target.value && team.value.agents.some((a) => a.id === initial) ? initial : '')
const chosen = computed(() => team.value.agents.find((a) => a.id === agent.value))
const nameOf = (id: string) => team.value.agents.find((a) => a.id === id)?.draft.name || '已移除的 Agent'
const board = ref<QualityBoard>(),
  evidence = ref<Evidence>()
const focusIssue = ref('')
const notices = computed(() =>
  (board.value?.notices || []).filter((n) =>
    target.value ? initial === 'feedback' && n.id === target.value : !n.read,
  ),
)
const start = ref(''),
  end = ref(''),
  version = ref(0),
  model = ref(''),
  scene = ref('')
const metrics = computed(() => board.value?.report.metrics)
const waiting = ref(false),
  failed = ref(false)
const reportTab = computed(() => tab.value === '质量报表')
const data = computed(() => ({
  team: team.value.id,
  agent: agent.value,
  version: version.value,
  model: model.value,
  scenario: scene.value,
  from: start.value ? new Date(start.value + 'T00:00:00').getTime() : undefined,
  to: end.value ? new Date(end.value + 'T23:59:59.999').getTime() : undefined,
}))
const pending = computed(() => (waiting.value || ui.pending ? '正在处理，请完成后再操作' : ''))
let seq = 0
async function load() {
  if (missing.value) return
  const id = ++seq
  waiting.value = true
  failed.value = false
  const result = await attempt(() => requestQuality<QualityBoard>({ ...data.value, op: 'board' }))
  if (id !== seq || missing.value) return
  if (target.value) {
    if (!result) return deny()
    if (initial === 'review') {
      const item = result.reviews.find((r) => r.id === target.value && r.canReview && r.canRead)
      if (!edit.value || !item || !team.value.agents.some((a) => a.id === item.agent)) return deny()
      // The link carries a review id, not an agent id. Resolve it in the
      // authorized board first, then load that agent's own review policy.
      if (!agent.value) {
        agent.value = item.agent
        return
      }
      if (agent.value !== item.agent) return deny()
    } else if (result.notices.some((n) => n.id === target.value)) focusIssue.value = ''
    else {
      const issue = result.issues.find((i) => i.id === target.value)
      if (!issue?.manage || (issue.assignee && issue.assignee !== state.value.me.id)) return deny()
      focusIssue.value = issue.id
    }
  }
  board.value = result
  failed.value = !result
  waiting.value = false
}
function clearFilters() {
  version.value = 0
  model.value = scene.value = start.value = end.value = ''
}
watch([viewer, missing], () => {
  seq++
  agent.value = ''
  board.value = evidence.value = undefined
  focusIssue.value = ''
  waiting.value = false
  tab.value = '质量报表'
  clearFilters()
})
watch(agent, () => {
  board.value = evidence.value = undefined
  focusIssue.value = ''
  clearFilters()
})
watch(tabs, (list) => {
  if (!list.includes(tab.value)) choose('质量报表')
})
watch(board, (b) => {
  if (evidence.value && !b?.report.errors.some((r) => r.id === evidence.value?.runId && r.canRead))
    evidence.value = undefined
})
watch([data, () => state.value.stamp], () => void load(), { immediate: true })
function choose(title: string, issue = '') {
  target.value = ''
  tab.value = title
  focusIssue.value = issue
  if (!agent.value && (title === '题库与复测' || title === '抽查与评审'))
    agent.value = team.value.agents[0]?.id || ''
}
function showRetest(id: string) {
  agent.value = id
  choose('题库与复测')
}
async function update() {
  await attempt(() => refresh())
  await load()
}
async function download() {
  const query = data.value
  const output = await attempt(() => requestQuality<{ rows: unknown[][] }>({ ...query, op: 'export' }))
  if (output && query === data.value) csv('回答质量汇总', output.rows)
}
async function read(id: string) {
  await attempt(() => requestQuality({ team: team.value.id, op: 'read', id }))
  await update()
}
async function inspect(runId: string) {
  const key = viewer.value,
    version = seq
  const response = await attempt(() =>
    requestQuality<Evidence>({ team: team.value.id, op: 'evidence', runId }),
  )
  if (key === viewer.value && version === seq && response?.runId === runId) evidence.value = response
}
const segments = computed(() => {
  const m = metrics.value
  return m
    ? [
        { title: '正确', value: m.correct, color: 'var(--green)' },
        { title: '错误', value: m.wrong, color: 'var(--red)' },
        { title: '无法核验', value: m.unknown, color: '#db922d' },
        { title: '未抽检', value: m.unchecked, color: '#d7dbe6' },
      ]
    : []
})
function changed(message?: string) {
  target.value = ''
  if (message) toast(message)
  void update()
}
</script>
<template>
  <header class="page-head web-header quality-head">
    <div>
      <h1>回答质量</h1>
      <p>核对正式回答的依据，跟踪纠错进度和版本变化。</p>
    </div>
    <div v-if="!missing" class="row wrap">
      <Btn class="secondary" :why="pending" @click="update"><RefreshCw />刷新</Btn>
      <Btn v-if="reportTab && board?.canExport" class="primary" :why="pending" @click="download"
        ><Download />导出汇总</Btn
      >
    </div>
  </header>
  <InboxTarget v-if="missing" list="quality" label="查看回答质量" />
  <div v-else class="stack quality">
    <div class="row wrap toolbar">
      <nav class="tabs slim" aria-label="回答质量分类">
        <button v-for="t in tabs" :key="t" :class="{ active: tab === t }" @click="choose(t)">{{ t }}</button>
      </nav>
      <label class="row agent-filter"
        ><span>Agent</span
        ><select v-model="agent" aria-label="选择 Agent" @change="target = ''">
          <option value="">全部可见范围</option>
          <option v-for="a in team.agents" :key="a.id" :value="a.id">{{ a.draft.name }}</option>
        </select></label
      >
    </div>
    <p v-if="failed" class="info warn">暂时无法读取质量记录，请检查权限与筛选条件后刷新。</p>
    <p v-if="waiting && !board" class="hint" role="status">正在读取质量记录…</p>
    <div v-if="reportTab" class="filters web-card">
      <label class="field"><span>开始日期</span><input v-model="start" type="date" /></label>
      <label class="field"><span>结束日期</span><input v-model="end" type="date" /></label>
      <label class="field"
        ><span>发布版本</span
        ><select v-model="version">
          <option :value="0">全部版本</option>
          <option v-for="v in board?.report.versions" :key="v" :value="v">v{{ v }}</option>
        </select></label
      >
      <label class="field"
        ><span>模型</span
        ><select v-model="model">
          <option value="">全部模型</option>
          <option v-for="m in board?.report.models" :key="m.id" :value="m.id">{{ m.name }}</option>
        </select></label
      >
      <label class="field"
        ><span>场景</span
        ><select v-model="scene">
          <option value="">全部场景</option>
          <option v-for="(label, k) in scenarios" :key="k" :value="k">{{ label }}</option>
        </select></label
      >
      <button class="text-btn" @click="clearFilters">清空筛选</button>
    </div>
    <template v-if="board && metrics">
      <div v-for="notice in notices" :key="notice.id" class="info warn row wrap">
        <span class="grow">{{ nameOf(notice.agent) }} · {{ notice.text }}</span>
        <span v-if="notice.read">已读</span>
        <button v-else class="text-btn" @click="read(notice.id)">标为已读</button>
      </div>
      <template v-if="reportTab">
        <section class="web-card stack">
          <div class="row wrap">
            <h3>{{ team.name }} · {{ metrics.total.toLocaleString() }} 条正式回答</h3>
            <small>{{ board.report.scope }}</small>
          </div>
          <div class="measures">
            <div>
              <span>已核验准确率</span><strong>{{ percentage(metrics.accuracy) }}</strong>
              <small>{{ metrics.correct }} 条正确 / {{ metrics.verified }} 条已核验</small>
            </div>
            <div>
              <span>核验覆盖率</span><strong>{{ percentage(metrics.coverage) }}</strong>
              <small>{{ metrics.verified }} 条已核验 / {{ metrics.total }} 条回答</small>
            </div>
          </div>
          <div class="coverage" v-if="metrics.total" aria-hidden="true">
            <span v-for="s in segments" :style="{ flexGrow: s.value, background: s.color }" :key="s.title" />
          </div>
          <div class="row wrap legend">
            <span v-for="s in segments" :key="s.title"
              ><i :style="{ background: s.color }" />{{ s.title }} {{ s.value }}</span
            >
          </div>
          <p class="hint">
            按正式回答去重，采用最新有效的依据或人工核实结果。准确率只适用于已核验样本。风险抽样和人工反馈可能改变样本分布，AI
            评分单独展示。
          </p>
          <p v-if="!metrics.total" class="info">
            当前范围还没有正式回答。可切换 Agent、清空筛选，或先到对话工作台提问。
          </p>
        </section>
        <section class="web-card stack">
          <h3>回答与评测明细</h3>
          <div class="totals">
            <div v-for="[k, v] in reportRows(metrics).slice(2)" :key="k">
              <span>{{ k }}</span><strong>{{ v }}</strong>
            </div>
          </div>
          <small>指令遵循按最新有效人工评审的要求符合度达到 70 分统计。样例和评审调用另计。</small>
          <p v-for="g in metrics.auditGroups" :key="g.rule">
            {{ g.rule }} · 样本 {{ g.count }} · 分歧 {{ g.differences }} · 待裁定 {{ g.pending }}<br />
            <small
              >普通回答 {{ g.risks.normal }} · 低分或差评 {{ g.risks.low }} · 纠错投诉
              {{ g.risks.complaint }} · 无法核验 {{ g.risks.unknown }}</small
            >
          </p>
        </section>
        <section class="web-card stack">
          <h3>错误与待核实回答</h3>
          <p class="hint" v-if="!board.report.errors.length">
            没有可查看的错误明细。只有获准的接收人可以核对原始依据。
          </p>
          <div v-for="r in board.report.errors" :key="r.id" class="row wrap problem">
            <div class="grow">
              <strong>{{ nameOf(r.agent) }} · v{{ r.version }} · {{ verdictNames[r.status] }}</strong>
              <p class="hint">
                {{ dateTime(r.at) }} · {{ r.id }} ·
                {{ r.changes.length ? '版本变更 ' + r.changes.join('、') : '配置无变化' }}
              </p>
            </div>
            <button v-if="r.issue" class="text-btn" @click="choose('问题反馈', r.issue)">处理进度</button>
            <Btn
              class="secondary sm"
              :why="pending || (!r.canRead && '原文已删除或未授权，请由仍有访问权的原用户核对')"
              @click="inspect(r.id)"
              >核对依据</Btn
            >
          </div>
        </section>
      </template>
      <template v-else-if="tab === '问题反馈'">
        <button v-if="focusIssue || target" class="text-btn" @click="choose('问题反馈')">查看全部反馈</button>
        <QualityCases
          v-if="!target || focusIssue"
          :issues="board.issues.filter((i) => !focusIssue || i.id === focusIssue)"
          @changed="changed"
          @test="showRetest"
        />
      </template>
      <p v-else-if="!chosen" class="info">请先选择一个 Agent，再管理它的题库和抽查策略。</p>
      <QualityBank
        v-else-if="tab === '题库与复测'"
        :key="chosen.id"
        :agent="chosen"
        :manage="board.manage"
        :policy="board.policy"
        @changed="changed"
      />
      <template v-else>
        <button v-if="target" class="text-btn" @click="choose('抽查与评审')">查看全部评审</button>
        <QualityReviews
          :key="chosen.id"
          :agent="chosen"
          :manage="!target && board.manage"
          :initial="target"
          :reviews="board.reviews.filter((r) => !target || r.id === target)"
          :policy="board.policy"
          @unavailable="deny"
          @changed="changed"
        />
      </template>
    </template>
  </div>
  <Modal v-if="evidence" :width="620" title="核对依据" :exit="() => (evidence = undefined)">
    <div class="stack">
      <strong>{{ evidence.redacted ? '获准的脱敏副本' : '本人原回答' }}</strong>
      <p class="source">{{ evidence.question }}</p>
      <p class="source">{{ evidence.answer }}</p>
      <p v-for="s in evidence.details" class="info">{{ s }}</p>
      <details v-if="evidence.history?.length">
        <summary>历次核验结论</summary>
        <p class="hint" v-for="item in evidence.history">
          {{ dateTime(item.at) }} · {{ verdictNames[item.status] }}
        </p>
      </details>
      <p class="hint" v-if="!evidence.details.length">没有可展示的原始核验依据，请先补充材料。</p>
    </div>
  </Modal>
</template>
<style scoped>
.quality-head {
  margin-bottom: 24px;
}
.quality {
  padding-bottom: 26px;
  overflow-wrap: anywhere;
}
.toolbar {
  justify-content: space-between;
}
.toolbar .tabs {
  flex-wrap: wrap;
  height: auto;
  max-width: 100%;
}
.agent-filter {
  max-width: min(100%, 340px);
  font-size: 13px;
  color: var(--soft);
}
.agent-filter select {
  min-width: 0;
}
.filters {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(145px, 100%), 1fr));
  gap: 14px;
  align-items: end;
}
.filters .text-btn {
  height: 40px;
  justify-content: center;
}
.filters :is(input, select) {
  min-width: 0;
  max-width: 100%;
}
.measures {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  color: var(--text);
}
.measures div {
  display: grid;
  gap: 4px;
}
.measures strong {
  font-size: clamp(21px, 3.6vw, 34px);
  font-variant-numeric: tabular-nums;
  color: var(--ink);
}
.coverage {
  height: 13px;
  display: flex;
  overflow: hidden;
  border-radius: 6px;
}
.legend {
  gap: 10px 24px;
  font-size: 13px;
}
.legend i {
  display: inline-block;
  width: 9px;
  height: 9px;
  border-radius: 3px;
  margin-right: 6px;
}
.totals {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr));
  gap: 0 32px;
}
.totals div {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0;
  border-top: 1px solid var(--line);
  font-size: 13px;
  color: var(--text);
}
.totals strong {
  font-variant-numeric: tabular-nums;
  color: var(--ink);
}
.problem {
  border-top: 1px solid var(--line);
  padding-top: 12px;
}
.problem .grow {
  min-width: min(100%, 230px);
}
.source {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
@media (max-width: 550px) {
  .filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    padding: 14px;
  }
  .measures small {
    font-size: 11px;
  }
  .agent-filter {
    width: 100%;
    max-width: none;
  }
  .toolbar .tabs button {
    font-size: 12px;
    padding-inline: 8px;
  }
}
</style>
