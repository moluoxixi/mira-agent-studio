<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { current, go, leave } from '../../../../../router/navigation.ts'
import { can, principal } from '../../../../../utils/request/platform.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import {
  moment,
  pendingReason,
  protectChanges,
  useReceipt,
  useSubmission,
} from '../../../governance/public.ts'
import {
  exceptionRule,
  changeQuota,
  quotaInfo,
  listBaselines,
  listRequests,
  requestException,
  decideException,
  setBaseline,
} from '../../client.ts'
import { amountE8, yuan } from '../../composables/useCurrency.ts'

type Request = Awaited<ReturnType<typeof listRequests>>[number]
const { run, busy, error, success } = useOperation()
const submit = useSubmission()
const { execute, pending } = useReceipt(changeQuota)
const totals = ref<Awaited<ReturnType<typeof quotaInfo>>>()
const rule = ref<number>()
const confirmed = ref<Awaited<ReturnType<typeof changeQuota>>>()
const newLimit = ref('')
const items = ref<Request[]>([])
const history = ref<Awaited<ReturnType<typeof listBaselines>>>([])
const moreBaselines = ref(false),
  moreRequests = ref(false)
const requested = computed(() => current.value.split('/')[1])
const visible = computed(() =>
  requested.value ? items.value.filter((item) => item.exceptionId === requested.value) : items.value,
)
const purpose = ref('')
const amount = ref('')
const expires = ref('')
const baseline = ref({ purpose: '', amount: '', samples: 1, start: '', end: '' })
const status: Record<string, string> = { pending: '待独立审批', approved: '已批准', rejected: '已拒绝' }
protectChanges(
  () =>
    !!(
      newLimit.value ||
      pending.value ||
      purpose.value ||
      amount.value ||
      expires.value ||
      baseline.value.purpose ||
      baseline.value.amount ||
      baseline.value.start ||
      baseline.value.end
    ),
)

async function loadRequests(append = false) {
  const last = append ? items.value.at(-1) : undefined
  const page = await listRequests(
    requested.value
      ? { exceptionId: requested.value }
      : { before: last?.requestedMs, after: last?.exceptionId },
  )
  items.value = append ? [...items.value, ...page] : page
  moreRequests.value = !requested.value && page.length === 100
}
async function loadHistory(append = false) {
  const page = await listBaselines(append ? history.value.at(-1) : undefined)
  history.value = append ? [...history.value, ...page] : page
  moreBaselines.value = page.length === 100
}
async function load() {
  items.value = []
  history.value = []
  moreBaselines.value = moreRequests.value = false
  totals.value = undefined
  rule.value = undefined
  if (!requested.value) {
    if (can('budget.quota')) totals.value = await quotaInfo()
    if (can('budget.exception')) rule.value = totals.value?.ruleRevision ?? (await exceptionRule())
  }
  if (can('budget.requests')) await loadRequests()
  if (!requested.value && can('budget.baseline')) await loadHistory()
}
async function refresh() {
  if (pending.value || !leave()) return
  newLimit.value = purpose.value = amount.value = expires.value = ''
  baseline.value = { purpose: '', amount: '', samples: 1, start: '', end: '' }
  confirmed.value = undefined
  await load()
}
async function adjust() {
  const prior = totals.value
  if (!prior || !can('budget.quota') || requested.value) return
  confirmed.value = undefined
  if (!pending.value) {
    const limitE8 = amountE8(newLimit.value)
    if (limitE8 === prior.limitE8) throw new Error('新上限与现行配额相同，请修改金额。')
    if (
      !window.confirm(
        '将企业 AI 预算上限从 ' +
          yuan(prior.limitE8) +
          ' 元改为 ' +
          yuan(limitE8) +
          ' 元？原规则下的临时额度和待审申请将失效，已发生的费用和预留会保留。',
      )
    )
      return
    confirmed.value = await execute({ expectedRevision: prior.revision, limitE8 })
  } else {
    confirmed.value = await execute()
  }
  newLimit.value = ''
  await load()
}
function apply() {
  const ruleRevision = rule.value
  if (!ruleRevision || !can('budget.exception') || pending.value) return
  void run(async () => {
    const expiresMs = new Date(expires.value).getTime()
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now() || expiresMs > Date.now() + 31 * 86400000)
      throw new Error('请选择未来 31 天内的截止时间。')
    const cost = amountE8(amount.value)
    if (cost === 0) throw new Error('申请金额必须大于零。')
    await submit(requestException, { ruleRevision, purpose: purpose.value, amountE8: cost, expiresMs })
    purpose.value = amount.value = expires.value = ''
    if (can('budget.requests')) await loadRequests()
  }, '例外申请已提交，等待另一位审批人核对。')
}
function decide(item: Request, decision: 'approved' | 'rejected') {
  if (
    item.currentRule !== 1 ||
    !can('budget.decide') ||
    item.applicant === principal.value?.actor ||
    item.state !== 'pending' ||
    item.expiresMs <= Date.now()
  )
    return
  const verb = decision === 'approved' ? '批准' : '拒绝'
  if (!window.confirm('确认' + verb + '“' + item.purpose + '”的 ' + yuan(item.amountE8) + ' 元例外申请？'))
    return
  void run(
    async () => {
      await submit(decideException, {
        exceptionId: item.exceptionId,
        expectedRevision: item.revision,
        decision,
      })
      await loadRequests()
    },
    '已' + verb + '此申请。',
  )
}
function record() {
  void run(async () => {
    const data = baseline.value
    const startMs = new Date(data.start).getTime()
    const endMs = new Date(data.end).getTime()
    if (!(startMs < endMs && endMs <= Date.now())) throw new Error('请选择一个已经结束的有效时间段。')
    await submit(setBaseline, {
      purpose: data.purpose,
      amountE8: amountE8(data.amount),
      samples: data.samples,
      startMs,
      endMs,
    })
    baseline.value = { purpose: '', amount: '', samples: 1, start: '', end: '' }
    await loadHistory()
  }, '基线已记录。此操作不会改变预算上限。')
}
onMounted(() => run(load))
</script>

<template>
  <div class="p-page" :aria-busy="busy">
    <div class="p-heading">
      <div>
        <h1>资源配额</h1>
        <p>企业 AI 资源预算以人民币元计量。临时额度按用途申请，由另一位审批人核对。</p>
      </div>
      <Btn
        class="secondary"
        :why="(busy && pendingReason) || (!!pending && '请先按原操作号核对配额调整。')"
        @click="run(refresh)"
        >刷新记录</Btn
      >
    </div>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
    <p v-if="success" role="status" class="p-success">{{ success }}</p>
    <p v-if="confirmed" role="status" class="p-success">
      已核对第 {{ confirmed.ruleRevision }} 版配额，上限为 {{ yuan(confirmed.limitE8) }} 元。
    </p>
    <form
      v-if="!requested && can('budget.quota') && totals"
      class="p-panel p-stack"
      @submit.prevent="run(adjust)"
    >
      <div class="p-between">
        <h2>企业 AI 预算上限</h2>
        <span class="p-badge">规则版本 {{ totals.ruleRevision }}</span>
      </div>
      <p>
        当前上限 <strong>{{ yuan(totals.limitE8) }} 元</strong>
      </p>
      <p class="p-muted">新上限须覆盖已结算和已预留的费用。变更后，旧规则下的临时额度及待审申请失效。</p>
      <p v-if="pending" role="status">
        待核对的上限为 {{ yuan(pending.fields.limitE8) }} 元，操作号 {{ pending.requestId }}。
      </p>
      <label v-else class="p-field"
        >新上限（元）
        <input
          v-model.trim="newLimit"
          inputmode="decimal"
          maxlength="17"
          required
          placeholder="最多八位小数"
        />
      </label>
      <div class="p-actions">
        <Btn
          class="primary"
          type="submit"
          :why="(busy && pendingReason) || (!pending && !newLimit && '请先填写新的企业 AI 预算上限。')"
        >
          {{ pending ? '按原号核对' : '核对并调整上限' }}
        </Btn>
      </div>
    </form>
    <form
      v-if="!requested && can('budget.exception') && rule && !pending"
      class="p-panel p-stack"
      @submit.prevent="apply"
    >
      <div class="p-between">
        <h2>申请临时额度</h2>
        <span class="p-badge">预算规则 {{ rule }}</span>
      </div>
      <div class="p-form">
        <label class="p-field"
          >计费用途<input
            v-model.trim="purpose"
            maxlength="128"
            required
            placeholder="与计费记录中的用途一致"
        /></label>
        <label class="p-field"
          >申请金额（元）<input v-model.trim="amount" inputmode="decimal" required placeholder="最多八位小数"
        /></label>
        <label class="p-field"
          >截止时间（31 天内）<input v-model="expires" type="datetime-local" required
        /></label>
      </div>
      <div class="p-actions">
        <Btn
          class="primary"
          type="submit"
          :why="
            (busy && pendingReason) ||
            ((!purpose || !amount || !expires) && '请填写用途、申请金额和截止时间。')
          "
          >提交申请</Btn
        >
      </div>
    </form>
    <section v-if="can('budget.requests')" class="p-panel p-stack">
      <div class="p-between">
        <h2>
          例外申请<span v-if="requested"> · {{ requested.slice(-10) }}</span>
        </h2>
        <Btn v-if="requested" class="secondary" :why="busy && pendingReason" @click="go('quota')"
          >全部申请</Btn
        >
      </div>
      <div v-if="visible.length" class="p-table">
        <table>
          <thead>
            <tr>
              <th>申请人</th>
              <th>用途</th>
              <th>规则版本</th>
              <th>金额（元）</th>
              <th>截止时间</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in visible" :key="item.exceptionId">
              <td>{{ item.applicant }}</td>
              <td>{{ item.purpose }}</td>
              <td>{{ item.ruleRevision ?? '待核对' }}</td>
              <td>{{ yuan(item.amountE8) }}</td>
              <td>{{ moment(item.expiresMs) }}</td>
              <td>
                {{
                  item.currentRule == null
                    ? '待核对规则版本'
                    : item.currentRule !== 1
                      ? '旧规则 · ' + status[item.state] + '（已失效）'
                      : item.expiresMs <= Date.now() && item.state !== 'rejected'
                        ? '已过期'
                        : status[item.state]
                }}
              </td>
              <td>
                <div
                  v-if="
                    can('budget.decide') &&
                    item.currentRule === 1 &&
                    !pending &&
                    item.state === 'pending' &&
                    item.expiresMs > Date.now() &&
                    item.applicant !== principal?.actor
                  "
                  class="p-row"
                >
                  <Btn class="secondary" :why="busy && pendingReason" @click="decide(item, 'approved')"
                    >批准</Btn
                  >
                  <Btn class="danger" :why="busy && pendingReason" @click="decide(item, 'rejected')"
                    >拒绝</Btn
                  >
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else-if="!busy" class="p-muted">
        {{ requested ? '当前无法查看这笔申请，请刷新待办核对。' : '暂无可查看的例外申请。' }}
      </p>
      <Btn
        v-if="moreRequests"
        class="secondary"
        :why="busy && pendingReason"
        @click="run(() => loadRequests(true))"
        >加载更早的申请</Btn
      >
    </section>
    <form v-if="!requested && can('budget.baseline')" class="p-panel p-stack" @submit.prevent="record">
      <h2>记录历史基线</h2>
      <p class="p-muted">按已结束的时间段记录同期用量，供后续预算评估。</p>
      <div class="p-form">
        <label class="p-field">用途<input v-model.trim="baseline.purpose" maxlength="128" required /></label>
        <label class="p-field"
          >样本数量<input v-model.number="baseline.samples" type="number" min="1" step="1" required
        /></label>
        <label class="p-field"
          >金额（元）<input v-model.trim="baseline.amount" inputmode="decimal" required
        /></label>
        <label class="p-field"
          >开始时间<input v-model="baseline.start" type="datetime-local" required
        /></label>
        <label class="p-field">结束时间<input v-model="baseline.end" type="datetime-local" required /></label>
      </div>
      <div class="p-actions">
        <Btn
          class="secondary"
          type="submit"
          :why="
            (busy && pendingReason) ||
            ((!baseline.amount || !baseline.purpose || !baseline.start || !baseline.end) &&
              '请先完整填写历史基线和统计区间。')
          "
          >记录基线</Btn
        >
      </div>
    </form>
    <section v-if="!requested && can('budget.baseline')" class="p-panel p-stack">
      <h2>历史基线</h2>
      <div v-if="history.length" class="p-table">
        <table>
          <thead>
            <tr>
              <th>用途</th>
              <th>统计区间</th>
              <th>样本数</th>
              <th>金额（元）</th>
              <th>登记时间</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in history" :key="item.baselineId">
              <td>{{ item.purpose }}</td>
              <td>{{ moment(item.startMs) }} 至 {{ moment(item.endMs) }}</td>
              <td>{{ item.samples }}</td>
              <td>{{ yuan(item.amountE8) }}</td>
              <td>{{ moment(item.recordedMs) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else-if="!busy" class="p-muted">尚无已登记的历史基线。</p>
      <Btn
        v-if="moreBaselines"
        class="secondary"
        :why="busy && pendingReason"
        @click="run(() => loadHistory(true))"
        >加载更早的基线</Btn
      >
    </section>
  </div>
</template>
