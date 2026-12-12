<script setup lang="ts">
import { effectiveBudget } from '../../shared/types'
import { ref, computed, onMounted, watch } from 'vue'
import {
  Download,
  Plus,
  Activity,
  Coins,
  Timer,
  ShieldCheck,
  ChartNoAxesColumn,
  RefreshCw,
  CircleDollarSign,
  PencilLine,
  Trash2,
} from '@lucide/vue'
import { state, team, admin, publish, api, ui, act, attempt, go, modelName, member } from '../studio'
import { csv } from '../web'
import { scopeLabels, type Metrics, type Quota, type Aggregate } from '../../shared/web'
import Empty from '../components/Empty.vue'
import Modal from '../components/Modal.vue'
const days = ref(7),
  metric = ref<'calls' | 'cost' | 'tokens'>('calls'),
  mode = ref<'agents' | 'members' | 'models'>('agents')
const tab = ref('使用概览'),
  data = ref<Metrics>(),
  agent = ref(''),
  user = ref(''),
  model = ref('')
const views = { agents: 'Agent', members: '成员', models: '模型' }
const types = { calls: '运行次数', tokens: 'Token', cost: '费用' }
const format = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 6 })
const amount = (n: number) => '¥' + format(n)
const success = (s: Aggregate) => (s.calls ? ((100 * s.completed) / s.calls).toFixed(1) + '%' : '—')
const max = computed(() => Math.max(...(data.value?.days.map((d) => d[metric.value]) || []), 0.000001))
let seq = 0
async function load() {
  const n = ++seq
  await attempt(async () => {
    const result = await api<Metrics>('metrics', {
      team: team.value.id,
      days: days.value,
      user: user.value,
      agent: agent.value,
      model: model.value,
    })
    if (n === seq) data.value = result
  })
}
onMounted(load)
watch([days, agent, user, model], load)
const names = (d: Quota) =>
  d.scope === 'team'
    ? team.value.name
    : d.scope === 'member'
      ? member(d.id)
      : d.scope === 'agent'
        ? team.value.agents.find((a) => a.id === d.id)?.draft.name || d.id
        : modelName(d.id)
const rows = computed(() => data.value?.[mode.value] || [])
function report() {
  if (!data.value) return
  const columns = [
    '类型',
    '名称',
    'ID',
    '次数',
    '已完成',
    '失败',
    '停止',
    '总 Token',
    '估计费用（元）',
    '累计耗时（毫秒）',
    '好评',
    '差评',
  ]
  const result = (label: string, rows: Aggregate[]) =>
    rows.map((r) => [
      label,
      r.name,
      r.id,
      r.calls,
      r.completed,
      r.errors,
      r.stopped,
      r.tokens,
      r.cost,
      r.ms,
      r.good,
      r.bad,
    ])
  csv('Mira 用量明细-' + team.value.name, [
    columns,
    ...result('按日', data.value.days),
    ...result('按成员', data.value.members),
    ...result('按助手', data.value.agents),
    ...result('按模型', data.value.models),
  ])
}
const keys = ['calls', 'tokens', 'cost', 'rpm', 'concurrent'] as const
const fields = {
  calls: '每日运行次数',
  tokens: '每日 Token',
  cost: '每日费用（元）',
  rpm: '每分钟请求数',
  concurrent: '最大并发任务数',
}
const modal = ref(''),
  initial = ref(false)
const empty = (): Quota => ({
  scope: 'team',
  id: team.value.id,
  calls: 0,
  tokens: 0,
  cost: 0,
  rpm: 0,
  concurrent: 0,
})
const quota = ref<Quota>(empty())
const candidates = computed(() => {
  switch (quota.value.scope) {
    case 'member':
      return team.value.members
    case 'agent':
      return team.value.agents.map((a) => ({ id: a.id, name: a.draft.name }))
    case 'model':
      return state.value.providers
    default:
      return [team.value]
  }
})
function changeScope() {
  quota.value.id = candidates.value[0]?.id || ''
}
function editLimit(q?: Quota) {
  initial.value = !!q
  quota.value = q
    ? {
        scope: q.scope,
        id: q.id,
        calls: q.calls,
        tokens: q.tokens,
        cost: q.cost,
        rpm: q.rpm,
        concurrent: q.concurrent,
      }
    : empty()
  modal.value = 'quota'
}
const why = computed(() => {
  if (ui.pending) return '处理完成后可以保存'
  if (!quota.value.id) return '请选择配额对象'
  if (
    !initial.value &&
    data.value?.quotas.some((q) => q.scope === quota.value.scope && q.id === quota.value.id)
  )
    return '此对象已有配额，请编辑原有记录'
  if (!keys.some((k) => quota.value[k] > 0)) return '请填写至少一项大于零的限制'
  if (
    keys.some(
      (k) =>
        !Number.isFinite(quota.value[k]) ||
        quota.value[k] < 0 ||
        (k !== 'cost' && !Number.isInteger(quota.value[k])),
    )
  )
    return '请检查数值，次数需为非负整数'
  return ''
})
async function save() {
  if (await act({ op: 'quota.save', ...quota.value }, '已更新配额')) {
    modal.value = ''
    await load()
  }
}
async function remove(q: Quota) {
  if (
    confirm('移除「' + names(q) + '」的单独配额？团队的每日总额度仍然生效。') &&
    (await act({ op: 'quota.remove', id: q.id, scope: q.scope }, '已移除配额'))
  )
    await load()
}
const progress = (n: number, total: number) => Math.min(100, (n / total) * 100)
type Rule = Metrics['quotas'][number]
function used(q: Rule, k: (typeof keys)[number]) {
  return k === 'rpm' ? q.minute : k === 'concurrent' ? q.running : q.usage[k]
}
function width(count: number, total: number) {
  return count ? Math.max(2, (count / total) * 100) + '%' : '0'
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>用量与预算</h1>
      <p>{{ publish ? '了解各个团队成员、Agent 和模型的运行情况。' : '查看自己在本团队中的使用情况。' }}</p>
    </div>
    <div class="row">
      <Btn class="ico" tip="刷新统计" @click="load"><RefreshCw /></Btn>
      <Btn class="secondary" v-if="tab === '使用概览'" :why="!data ? '请等待统计加载' : ''" @click="report"
        ><Download />导出 CSV</Btn
      >
      <button class="primary" v-else-if="admin" @click="editLimit()"><Plus />添加配额</button>
    </div>
  </header>
  <div class="stack">
    <div class="row wrap">
      <div class="tabs slim">
        <button v-for="t in ['使用概览', '预算与限制']" :class="{ active: tab === t }" @click="tab = t">
          {{ t }}
        </button>
      </div>
      <div class="filter-set push" v-if="tab === '使用概览'">
        <select v-model="agent" aria-label="按 Agent 筛选">
          <option value="">全部 Agent</option>
          <option v-for="a in team.agents" :value="a.id">{{ a.draft.name }}</option>
        </select>
        <select v-model="model" aria-label="按模型筛选">
          <option value="">全部模型</option>
          <option v-for="m of state.providers" :value="m.id">{{ m.name }}</option>
        </select>
        <select v-model="user" v-if="publish" aria-label="按成员筛选">
          <option value="">全部成员</option>
          <option v-for="m of team.members" :value="m.id">{{ m.name }} · {{ m.id.slice(-5) }}</option>
        </select>
        <select v-model.number="days" aria-label="统计区间">
          <option :value="1">今天</option>
          <option v-for="n in [7, 14, 30, 90]" :value="n">近 {{ n }} 天</option>
        </select>
      </div>
    </div>
    <template v-if="tab === '使用概览' && data">
      <div class="web-metrics">
        <div class="web-card">
          <span><Activity />运行次数</span><b>{{ format(data.totals.calls) }}</b>
          <p class="hint">失败 {{ data.totals.errors }} 次</p>
        </div>
        <div class="web-card">
          <span><ShieldCheck />完成率</span><b>{{ success(data.totals) }}</b>
          <p class="hint">已完成 {{ data.totals.completed }} 次</p>
        </div>
        <div class="web-card">
          <span><Coins />Token 用量</span><b>{{ format(data.totals.tokens) }}</b>
          <p class="hint">含输入与输出</p>
        </div>
        <div class="web-card">
          <span><CircleDollarSign />估算费用</span><b>{{ amount(data.totals.cost) }}</b>
          <p class="hint">按运行时单价</p>
        </div>
        <div class="web-card">
          <span><Timer />P95 耗时</span><b>{{ data.p95 ? (data.p95 / 1000).toFixed(2) + 's' : '—' }}</b>
          <p class="hint">95% 的成功请求在此内完成</p>
        </div>
      </div>
      <section class="web-card stack">
        <div class="row wrap">
          <h3 class="row grow"><ChartNoAxesColumn class="purple" :size="18" />每日趋势</h3>
          <select class="auto" v-model="metric" aria-label="趋势指标">
            <option v-for="(v, k) in types" :value="k">{{ v }}</option>
          </select>
        </div>
        <div class="bars" :class="{ many: days > 14 }" role="figure" :aria-label="types[metric] + '每日趋势'">
          <div
            class="plot"
            v-for="d of data.days"
            :key="d.id"
            :title="d.name + ' · ' + format(d[metric])"
            tabindex="0"
          >
            <div class="well">
              <div class="column" :style="{ height: width(d[metric], max) }"></div>
              <span class="value">{{ metric === 'cost' ? amount(d.cost) : format(d[metric]) }}</span>
            </div>
            <span class="xlabel">{{ d.name }}</span>
          </div>
        </div>
        <p class="hint">
          每个协作子任务单独计次。未返回详细用量时按文字量估算。未配置价格的模型记为 0 元，外部 A2A
          不含对端账单。
        </p>
      </section>
      <section class="web-card stack">
        <div class="row wrap">
          <h3 class="grow">使用明细</h3>
          <div class="tabs slim">
            <button v-for="(label, k) of views" @click="mode = k" :class="{ active: mode === k }">
              {{ label }}
            </button>
          </div>
        </div>
        <div class="data-table" v-if="rows.length">
          <table>
            <thead>
              <tr>
                <th>{{ views[mode] }}</th>
                <th>次数</th>
                <th>完成率</th>
                <th>失败</th>
                <th>Tokens</th>
                <th>估算费用</th>
                <th>好评 / 差评</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r of rows">
                <td>{{ r.name }}</td>
                <td>{{ r.calls }}</td>
                <td>{{ success(r) }}</td>
                <td>{{ r.errors }}</td>
                <td>{{ format(r.tokens) }}</td>
                <td>{{ amount(r.cost) }}</td>
                <td>{{ r.good }} / {{ r.bad }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <Empty v-else title="暂无运行数据" detail="发送一条消息后，可以在这里查看消耗和表现。" />
      </section>
    </template>
    <template v-else-if="data">
      <section class="web-card stack small">
        <div class="row">
          <h3 class="grow">团队每日总额度</h3>
          <button v-if="admin" class="text-btn" @click="go('team')">调整额度</button>
        </div>
        <div class="row">
          <strong>{{ state.today }} / {{ effectiveBudget(team) }} 次</strong
          ><small class="push">剩余 {{ Math.max(0, effectiveBudget(team) - state.today) }} 次</small>
        </div>
        <div class="progress">
          <i
            :class="{ warn: state.today / effectiveBudget(team) >= 0.8 }"
            :style="{ width: progress(state.today, effectiveBudget(team)) + '%' }"
          />
        </div>
      </section>
      <p class="role-note">
        每日额度按服务器当天统计。每次请求先按最大上下文预留 Token
        与费用，完成后按实际用量结算。多项限制同时生效。并发按独立任务链计算。
      </p>
      <div class="web-grid" v-if="data.quotas.length">
        <div class="web-card stack" v-for="rule in data.quotas">
          <div class="row">
            <span class="pill accent">{{ scopeLabels[rule.scope] }}</span><strong class="grow ellipsis">{{
              names(rule)
            }}</strong>
            <template v-if="admin"
              ><Btn tip="编辑配额" class="ico" @click="editLimit(rule)"><PencilLine /></Btn
              ><Btn tip="移除配额" class="ico danger-text" @click="remove(rule)"><Trash2 /></Btn
            ></template>
          </div>
          <template v-for="k of keys"
            ><div v-if="rule[k] > 0" class="stack small">
              <div class="row">
                <span>{{ fields[k] }}</span><small
                  class="push"
                  :class="{ 'danger-text': used(rule, k) >= rule[k] }"
                  >{{ format(used(rule, k)) }} / {{ format(rule[k]) }}</small
                >
              </div>
              <div class="progress">
                <i
                  :class="{ warn: used(rule, k) / rule[k] >= 0.8 }"
                  :style="{ width: progress(used(rule, k), rule[k]) + '%' }"
                />
              </div></div
          ></template>
        </div>
      </div>
      <Empty
        v-else
        title="暂未单独设置配额"
        :detail="
          admin
            ? '可以为成员、Agent 或模型设置每日费用、Token、频率和并发上限。'
            : '当前在团队每日总额度内使用。'
        "
      />
    </template>
  </div>
  <Modal v-if="modal" :title="initial ? '编辑配额' : '新建配额'" :exit="() => (modal = '')">
    <div class="stack">
      <div v-if="initial" class="info">{{ scopeLabels[quota.scope] }} · {{ names(quota) }}</div>
      <div class="form-cols" v-else>
        <label class="field"
          ><span>限制范围</span
          ><select v-model="quota.scope" @change="changeScope">
            <option v-for="(label, k) of scopeLabels" :value="k">{{ label }}</option>
          </select></label
        >
        <label class="field"
          ><span>对象</span
          ><select v-model="quota.id">
            <option v-for="c of candidates" :value="c.id">{{ c.name }} · {{ c.id.slice(-5) }}</option>
          </select></label
        >
      </div>
      <div class="form-cols">
        <label class="field" v-for="k in keys"
          ><span>{{ fields[k] }}</span
          ><input type="number" min="0" :step="k === 'cost' ? 0.01 : 1" v-model.number="quota[k]"
        /></label>
      </div>
      <p class="hint">
        填 0 表示该项不额外限制。默认每人同时运行一个任务。设置每日 Token
        上限时请至少留出一个模型上下文的空间。
      </p>
    </div>
    <template #footer
      ><button class="secondary" @click="modal = ''">取消</button
      ><Btn class="primary" :why="why" @click="save">保存配额</Btn></template
    >
  </Modal>
</template>
<style scoped>
.bars {
  display: flex;
  gap: 10px;
  padding: 0 0 4px;
  overflow: auto;
  font-variant-numeric: tabular-nums;
  scrollbar-width: thin;
}
.plot {
  flex: 1;
  min-width: 56px;
  text-align: center;
}
.well {
  height: 174px;
  padding-top: 24px;
  display: flex;
  flex-direction: column-reverse;
  align-items: center;
  border-bottom: 1px solid var(--line);
  background: repeating-linear-gradient(to top, #f0f1f6 0px, #f0f1f6 1px, transparent 1px, transparent 48px);
}
.column {
  width: min(42px, 65%);
  background: linear-gradient(#8b77f5, #c5b8fc);
  border-radius: 6px 6px 0 0;
  transition: height 0.25s;
}
.plot:hover .column,
.plot:focus .column {
  background: var(--purple);
}
.value,
.xlabel {
  font-size: 11px;
  color: var(--soft);
  display: block;
  padding: 5px 0;
}
.value {
  font-weight: 550;
  color: var(--ink);
  height: 0;
  padding: 0;
  position: relative;
  bottom: 22px;
}
.many .plot {
  min-width: 51px;
}
.progress {
  height: 7px;
  background: #eff0f7;
  border-radius: 10px;
  overflow: hidden;
}
.progress i {
  height: 100%;
  display: block;
  background: #8873ef;
  border-radius: 10px;
}
.progress i.warn {
  background: #efa854;
}
.data-table {
  overflow: auto;
}
table {
  border-collapse: collapse;
  font-size: 13px;
  min-width: 600px;
  width: 100%;
}
th,
td {
  padding: 12px 10px;
  border-bottom: 1px solid var(--line);
  font-variant-numeric: tabular-nums;
  text-align: right;
}
th {
  background: #f8f9fc;
  color: var(--soft);
  font-weight: 500;
  white-space: nowrap;
}
tr:last-child td {
  border: 0;
}
th:first-child,
td:first-child {
  text-align: left;
}
</style>
