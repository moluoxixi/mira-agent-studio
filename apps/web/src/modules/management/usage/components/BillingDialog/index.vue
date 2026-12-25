<script setup lang="ts">
import { ref, computed } from 'vue'
import { type Action } from '@mira/domain/types'
import {
  type Commit,
  type Panel,
  type Target,
  type Volume,
  type Scope,
  dimensions,
  signals,
  scopes,
  periods,
  services,
  sourceNames,
} from '@mira/domain/billing'
import { team, state, member, modelName } from '../../../../../composables/useSession'
import { ui } from '../../../../../composables/useUi'
import { logComponents } from '@mira/domain/logs'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{ initial: Action; panel: Panel; commit: Commit }>()
const emit = defineEmits<{ close: [] }>()
const x = props.initial
const op = x.op
const people = team.value.members.filter((m) => !m.digital)
const staff = team.value.members.filter((m) => m.digital)
const form = ref<Action>({
  scope: 'team',
  period: 'month',
  target: team.value.id,
  calls: 0,
  cost: 0,
  tokens: 0,
  rpm: 0,
  concurrent: 0,
  signal: 'budget',
  metric: 'calls',
  logSource: '',
  limit: 'daily',
  minimum: 1,
  window: 60,
  restrict: false,
  owner: state.value.me.id,
  kind: 'mcp',
  service: '*',
  unit: '次',
  source: 'estimate',
  price: 0,
  amount: 0,
  minutes: 0,
  hourly: 0,
  reviewMinutes: 0,
  sample: 0,
  ...x,
  reason: '',
})
const names: Record<string, string> = {
  'limit.save': x.platform ? '分配团队月预算' : x.id ? '编辑配额' : '添加配额',
  'limit.remove': '移除预算限制',
  'grant.request': '申请临时额度',
  'grant.decide': x.approve ? '批准临时额度' : '驳回临时额度',
  'rule.save': x.id ? '编辑告警规则' : '添加告警规则',
  'rule.remove': '移除告警规则',
  'invoice.import': x.call ? '录入上游回执' : '批量导入上游账单',
  'invoice.match': '匹配本地调用',
  'rate.save': '外部计费设置',
  'baseline.save': '人工对照数据',
  'alert.ack': '确认告警',
  'alert.claim': '认领告警',
  'alert.transfer': '转交告警',
  'alert.resolve': '标记告警已解决',
}
if (op === 'alert.transfer') form.value.owner = ''
const options = computed(() => {
  switch (form.value.scope) {
    case 'member':
      return people
    case 'employee':
      return staff.map((m) => ({ id: m.id, name: m.name + ' · ' + (m.staffCode || m.id) }))
    case 'model':
      return state.value.providers
    case 'agent':
      return team.value.agents.map((a) => ({ id: a.id, name: a.draft.name }))
    default:
      return [team.value]
  }
})
const targetLabel = (v: Target) =>
  v.scope === 'team' || v.scope === 'platform'
    ? team.value.name
    : v.scope === 'model'
      ? modelName(v.target)
      : v.scope === 'agent'
        ? team.value.agents.find((a) => a.id === v.target)?.draft.name || v.target
        : member(v.target)
const budget = computed(
  () =>
    props.panel.limits.find((b) => b.id === form.value.limit) ||
    props.panel.requestable.map((b) => ({ ...b, reset: 0 })).find((b) => b.id === form.value.limit),
)
const fields = Object.keys(dimensions) as (keyof Volume)[]
const bands = ref<string>(x.thresholds?.join(', ') || '70, 90, 100')
function switchSignal() {
  const f = form.value
  bands.value =
    f.signal === 'budget' ? '70, 90, 100' : f.signal === 'failure' ? '50' : f.signal === 'offline' ? '3' : ''
  f.metric = f.signal === 'budget' ? 'calls' : 'cost'
  f.logSource = ''
  f.scope = 'team'
  f.target = team.value.id
}
const local = (n: number) => new Date(n - new Date(n).getTimezoneOffset() * 60000).toISOString().slice(0, 16)
const until = ref(local(Math.min(Date.now() + 3600000, budget.value?.reset || Infinity)))
const from = ref(local(x.from || Date.now() - 7 * 86400000)),
  to = ref(local(x.to || Date.now()))
const batch = ref('')
const lines = computed(() =>
  batch.value
    .trim()
    .split(/\r?\n/)
    .filter((v) => v.trim())
    .map((line) => {
      const [id, call, value, input, output, corrects] = line
        .trim()
        .split(/[，,\t]/)
        .map((n) => n.trim().replace(/^"|"$/g, ''))
      return {
        id,
        call,
        amount: value ? Number(value) : NaN,
        input: input ? Number(input) : undefined,
        output: output ? Number(output) : undefined,
        corrects: corrects || undefined,
      }
    }),
)
const thresholds = computed(() =>
  bands.value
    .trim()
    .split(/[，,\s]+/)
    .map(Number),
)
const positive = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n > 0
const valid = (n: unknown) => n === 0 || positive(n)
const why = computed(() => {
  const f = form.value
  if (ui.pending) return '正在处理请求，完成后可提交'
  if (op === 'alert.transfer' && !f.owner) return '请选择接手的团队成员后提交'
  if (op === 'limit.save') {
    if (!f.target) return '请先选择预算对象'
    const keys = f.period === 'day' ? [...fields, 'rpm', 'concurrent'] : fields
    if (keys.some((k) => !valid(f[k]) || (k !== 'cost' && !Number.isInteger(f[k]))))
      return '请填写非负数，金额以外的指标须为整数'
    if (!keys.some((k) => positive(f[k]))) return '请至少设置一项大于零的限制'
    if (
      !x.id &&
      !x.platform &&
      props.panel.limits.some((v) => v.id === f.period + '/' + f.scope + '/' + f.target)
    )
      return '已有相同周期和对象的配额，请返回编辑原记录'
  }
  if (op === 'grant.request') {
    if (!positive(f.amount) || (f.metric === 'calls' && !Number.isInteger(f.amount)))
      return '请填写大于零的临时额度，次数须为整数'
    if (budget.value?.period === 'task' && !f.root?.trim()) return '请输入对应的根任务编号'
    const exp = Date.parse(until.value)
    if (!exp || exp <= Date.now() || (budget.value?.reset && exp > budget.value.reset))
      return '请将有效期设在当前时间之后且不晚于预算重置时间'
  }
  if (op === 'rule.save') {
    if (!f.owner) return '请选择站内通知责任人'
    if (f.signal === 'budget' && (!budget.value || !budget.value[f.metric as keyof Volume]))
      return '请选择已有上限的预算指标'
    if (f.signal !== 'budget' && !f.target) return '请先选择影响范围'
    if (thresholds.value.some((n) => !positive(n) || (['budget', 'failure'].includes(f.signal) && n > 100)))
      return '请填写正数阈值，百分比不能超过 100'
  }
  if (op === 'invoice.import') {
    if (x.call && (!f.receipt?.trim() || !valid(f.amount))) return '请填写上游回执编号和实收金额'
    if (!x.call && (!batch.value.trim() || lines.value.some((l) => !l.id || !l.call || !valid(l.amount))))
      return '请按每行回执编号、调用编号、实收金额的格式填写'
  }
  if (op === 'invoice.match' && !f.call?.trim()) return '请输入待匹配的本地调用编号'
  if (
    op === 'rate.save' &&
    (!f.service?.trim() || !f.unit?.trim() || (f.source !== 'unknown' && !valid(f.price)))
  )
    return '请填写服务编号、计费单位及非负单价'
  if (
    op === 'baseline.save' &&
    (!f.id ||
      !positive(f.minutes) ||
      !positive(f.sample) ||
      !positive(f.hourly) ||
      !valid(f.reviewMinutes) ||
      Date.parse(to.value) < Date.parse(from.value))
  )
    return '请选择员工，核对对照时段、样本数和人工费用'
  if (!f.reason.trim()) return '请填写用途或处理理由后提交'
  return ''
})
async function save() {
  if (why.value) return
  const payload = { ...form.value }
  if (op === 'grant.request') payload.until = Date.parse(until.value)
  if (op === 'rule.save') {
    payload.thresholds = thresholds.value
    if (payload.signal !== 'budget') delete payload.limit
    if (payload.scope !== 'team') delete payload.logSource
  }
  if (op === 'invoice.import')
    payload.rows = x.call
      ? [
          {
            id: payload.receipt,
            call: x.call,
            amount: payload.amount,
            corrects: x.corrects,
            input: valid(payload.input) ? payload.input : undefined,
            output: valid(payload.output) ? payload.output : undefined,
          },
        ]
      : lines.value
  if (op === 'baseline.save') {
    payload.from = Date.parse(from.value)
    payload.to = Date.parse(to.value)
  }
  if (await props.commit(payload)) emit('close')
}
</script>
<template>
  <Modal :title="names[op]" :exit="() => emit('close')" :width="550">
    <div class="stack">
      <p class="info" v-if="x.description">{{ x.description }}</p>
      <template v-if="op === 'rule.save'">
        <label class="field"
          ><span>监测指标</span
          ><select v-model="form.signal" @change="switchSignal">
            <option v-for="(name, k) in signals" :value="k">{{ name }}</option>
          </select></label
        >
        <div v-if="form.signal === 'budget'" class="form-cols">
          <label class="field"
            ><span>关联预算</span
            ><select v-model="form.limit" @change="form.metric = fields.find((k) => budget?.[k])">
              <option v-for="q in panel.limits.filter((b) => b.calls || b.tokens || b.cost)" :value="q.id">
                {{ periods[q.period] }} · {{ scopes[q.scope] }} · {{ targetLabel(q) }}
                {{ q.id === 'daily' ? '总额度' : '' }}
              </option>
            </select></label
          >
          <label class="field"
            ><span>预算指标</span
            ><select v-model="form.metric">
              <option v-for="k in fields.filter((k) => budget?.[k])" :value="k">{{ dimensions[k] }}</option>
            </select></label
          >
        </div>
      </template>
      <template v-if="op === 'limit.save' && !x.platform">
        <p v-if="x.id" class="info">
          {{ periods[form.period as keyof typeof periods] }} · {{ scopes[form.scope as Scope] }} ·
          {{ targetLabel({ scope: form.scope, target: form.target }) }}
        </p>
        <label v-else class="field"
          ><span>限制周期</span
          ><select v-model="form.period">
            <option v-for="(name, k) in periods" :value="k">{{ name }}</option>
          </select></label
        >
      </template>
      <div
        class="form-cols"
        v-if="
          (op === 'limit.save' && !x.id && !x.platform) || (op === 'rule.save' && form.signal !== 'budget')
        "
      >
        <label class="field"
          ><span>影响范围</span
          ><select v-model="form.scope" @change="form.target = options[0]?.id || ''">
            <option v-for="k in ['team', 'member', 'employee', 'agent', 'model'] as Scope[]" :value="k">
              {{ scopes[k] }}
            </option>
          </select></label
        >
        <label class="field"
          ><span>对象</span
          ><select v-model="form.target">
            <option v-for="v in options" :value="v.id">{{ v.name }}</option>
          </select></label
        >
      </div>
      <template v-if="op === 'limit.save'">
        <div class="form-cols">
          <label class="field" v-for="(label, k) in dimensions"
            ><span>{{ label }}</span
            ><input type="number" min="0" :step="k === 'cost' ? 'any' : 1" v-model.number="form[k]"
          /></label>
          <template v-if="form.period === 'day'"
            ><label class="field"
              ><span>每分钟请求数</span><input type="number" min="0" v-model.number="form.rpm" /></label
            ><label class="field"
              ><span>并发任务链</span><input type="number" min="0" v-model.number="form.concurrent" /></label
          ></template>
        </div>
        <p class="hint">填 0 表示这项不额外限制。余额不足以预留完整上下文时，请求将在发送前被拦截。</p>
      </template>
      <template v-if="op === 'rule.save'">
        <label class="field" v-if="form.scope === 'team' && ['offline', 'failure'].includes(form.signal)"
          ><span>信号来源</span
          ><select v-model="form.logSource">
            <option value="">调用账本 · 全部请求</option>
            <option value="*">日志中心 · 各服务</option>
            <option v-for="(name, source) in logComponents" :key="source" :value="source">
              日志中心 · {{ name }}
            </option>
          </select></label
        >
        <label class="field"><span>触发档位（用逗号分隔）</span><input v-model="bands" /></label>
        <div v-if="form.signal !== 'budget'" class="form-cols">
          <label class="field"
            ><span>统计窗口（分钟）</span
            ><input type="number" min="1" max="1440" v-model.number="form.window"
          /></label>
          <label class="field" v-if="form.signal === 'failure'"
            ><span>最少请求样本</span><input type="number" min="1" v-model.number="form.minimum"
          /></label>
        </div>
        <div class="form-cols">
          <label class="field"
            ><span>责任人</span
            ><select v-model="form.owner">
              <option v-for="m in people" :value="m.id">{{ m.name }}</option>
            </select></label
          >
          <label class="field"
            ><span>达到最高档时</span
            ><select v-model="form.restrict">
              <option :value="false">仅提醒</option>
              <option :value="true">限制新增调用</option>
            </select></label
          >
        </div>
        <p class="hint">
          通知发送至站内待办。限制只对选定范围生效，指标恢复后解除。预算告警每个周期每档通知一次。
        </p>
      </template>
      <template v-if="op === 'grant.request'">
        <p v-if="budget" class="info">
          {{ periods[budget.period] }} · {{ scopes[budget.scope] }} · {{ targetLabel(budget) }}
          {{ budget.reset ? ' · ' + new Date(budget.reset).toLocaleString('zh-CN') + ' 重置' : '' }}
        </p>
        <label class="field" v-if="budget?.period === 'task'"
          ><span>根任务编号</span><input v-model="form.root"
        /></label>
        <div class="form-cols">
          <label class="field"
            ><span>提额类型</span
            ><select v-model="form.metric">
              <option v-if="budget?.cost" value="cost">金额（元）</option>
              <option v-if="budget?.calls" value="calls">调用次数</option>
            </select></label
          ><label class="field"
            ><span>增加额度</span><input type="number" min="0" step="any" v-model.number="form.amount"
          /></label>
        </div>
        <label class="field"><span>有效期至</span><input type="datetime-local" v-model="until" /></label>
      </template>
      <template v-if="op === 'rate.save'">
        <div class="form-cols">
          <label class="field"
            ><span>费用分类</span
            ><select v-model="form.kind">
              <option v-for="(label, k) in services" :value="k">{{ label }}</option>
            </select></label
          ><label class="field"
            ><span>服务或环境编号</span><input v-model="form.service" placeholder="* 表示该类型默认费率"
          /></label>
        </div>
        <label class="field"
          ><span>来源</span
          ><select v-model="form.source">
            <option v-for="(label, k) in sourceNames" :value="k">{{ label }}</option>
          </select></label
        >
        <div class="form-cols">
          <label class="field"><span>计费单位</span><input maxlength="16" v-model="form.unit" /></label
          ><label class="field" v-if="form.source !== 'unknown'"
            ><span>{{ form.source === 'provider' ? '预留单价' : '估算单价' }}（元）</span
            ><input type="number" min="0" step="any" v-model.number="form.price"
          /></label>
        </div>
        <p class="hint">
          编号填 *
          用作同类默认费率。服务方金额优先于估算，缺少回传时按设定单价估算。运行端未提供数量时按一次计。
        </p>
      </template>
      <template v-if="op === 'invoice.import'">
        <template v-if="x.call">
          <p class="info">调用 {{ x.call }} {{ x.corrects ? ' · 更正回执 ' + x.corrects : '' }}</p>
          <div class="form-cols">
            <label class="field"><span>新回执编号</span><input v-model="form.receipt" /></label
            ><label class="field"
              ><span>实收金额（元）</span
              ><input type="number" min="0" step="any" v-model.number="form.amount"
            /></label>
          </div>
          <div class="form-cols">
            <label class="field"
              ><span>输入 Token（选填）</span
              ><input type="number" min="0" v-model.number="form.input" /></label
            ><label class="field"
              ><span>输出 Token（选填）</span><input type="number" min="0" v-model.number="form.output"
            /></label>
          </div>
        </template>
        <template v-else>
          <label class="field"
            ><span>粘贴账单行，每行一笔，最多 500 笔</span
            ><textarea
              v-model="batch"
              rows="6"
              placeholder="回执编号,调用编号,实收金额,输入 Token,输出 Token"
            />
          </label>
          <p class="hint">
            无需表头，按逗号或制表符分隔。前 3 列必填。金额单位为元，重复回执只处理一次。更正时在第 6
            列填原回执编号。
          </p>
        </template>
      </template>
      <label class="field" v-if="op === 'invoice.match'"
        ><span>回执 {{ x.id }} · 本地调用编号</span><input v-model="form.call"
      /></label>
      <template v-if="op === 'baseline.save'">
        <label class="field"
          ><span>数字员工</span
          ><select v-model="form.id">
            <option v-for="m in staff" :value="m.id">{{ m.name }} · {{ m.staffCode }}</option>
          </select></label
        >
        <div class="form-cols">
          <label class="field"><span>对照开始</span><input type="datetime-local" v-model="from" /></label
          ><label class="field"><span>对照结束</span><input type="datetime-local" v-model="to" /></label>
          <label
            v-for="(label, k) in {
              sample: '人工样本数',
              minutes: '人工分钟 / 件',
              reviewMinutes: '复核分钟 / 件',
              hourly: '人工时薪（元）',
            }"
            class="field"
            ><span>{{ label }}</span
            ><input type="number" min="0" step="any" v-model.number="form[k]"
          /></label>
        </div>
      </template>
      <label class="field" v-if="op === 'alert.transfer'">
        <span>接手人</span>
        <select v-model="form.owner">
          <option value="">请选择团队成员</option>
          <option v-for="m in people.filter((m) => m.id !== x.currentOwner)" :key="m.id" :value="m.id">
            {{ m.name }}
          </option>
        </select>
      </label>
      <p class="hint" v-if="op === 'alert.resolve'">
        标记解决后，系统仍会检查指标。指标恢复前，原有限制继续生效。
      </p>
      <p class="hint" v-if="op === 'grant.decide' || op.startsWith('alert.')">
        {{ x.id }} · 提交后保留处置记录，不自动重放任务。
      </p>
      <label class="field"
        ><span>{{ op === 'grant.request' ? '提额用途' : '处理理由' }}</span
        ><textarea
          v-model="form.reason"
          maxlength="240"
          rows="2"
          placeholder="请简述依据，勿填写业务正文或凭据"
        />
      </label>
    </div>
    <template #footer
      ><button class="secondary" @click="emit('close')">取消</button
      ><Btn class="primary" :why="why" @click="save">{{
        op === 'grant.decide'
          ? x.approve
            ? '批准'
            : '驳回'
          : op.endsWith('remove')
            ? '确认移除'
            : op === 'grant.request'
              ? '提交申请'
              : '确认提交'
      }}</Btn></template
    >
  </Modal>
</template>
