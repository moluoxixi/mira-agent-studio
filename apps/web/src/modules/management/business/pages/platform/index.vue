<script setup lang="ts">
import { NInput } from 'naive-ui'
import BaseNumber from '../../../../../components/BaseNumber/index.vue'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, onMounted, ref } from 'vue'
import { ArrowLeft, ArrowRight, ExternalLink, RefreshCw, Search, ShieldCheck } from '@lucide/vue'
import { current, go } from '../../../../../router/navigation.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { ui } from '../../../../../composables/useUi.ts'
import { can } from '../../../../../utils/request/platform.ts'
import {
  actOnReceipt,
  businessJob,
  businessJobs,
  prepareCall,
  purchaseCommand,
  readReceipt,
  resumeJob,
  type BusinessJob,
  type Receipt,
} from '../../client.ts'
import {
  authorizationLink,
  businessStates,
  preparation,
  purchaseArgs,
  purchaseLabels,
  receiptState,
  stockArgs,
  stockFields,
  businessSummaryLabel,
  businessLabel,
  boundArgs,
  fieldLabels,
} from '../../enterprise.ts'

const [, jobId, routeId] = current.value.split('/')
const caseId = jobId === 'staff' && routeId ? routeId : undefined
const reference = ref(''),
  destination = ref('')
const searched = ref<Receipt>()
const lookupType = ref<'operationId' | 'receiptId'>('operationId')
const lookupLabel = computed(() => (lookupType.value === 'receiptId' ? '仓储回执号' : '原业务号'))
const jobs = ref<Awaited<ReturnType<typeof businessJobs>>>([])
const job = ref<BusinessJob>()
const receipt = ref<Receipt>()
const lookup = ref(''),
  sku = ref(''),
  quantity = ref(1),
  original = ref('')
const { busy, run, error, success } = useOperation()
const locked = ref(false)
const wait = computed(() => (busy.value ? '正在核对，完成后可继续' : ''))
const purchase = computed(() => job.value?.tool === 'purchase_fulfillment')
const stepLabel = computed(() => purchaseLabels[job.value?.purchaseStep ?? ''])
const canRetry = computed(
  () =>
    purchase.value &&
    job.value?.state === 'failed' &&
    !!job.value.retryable &&
    receipt.value?.businessStatus === 'not_delivered' &&
    !!receipt.value.operationId &&
    can('enterprise.write') &&
    can('jobs.retry'),
)
const selected = ref<Record<string, string>>({})
const registered = computed(() => job.value?.registration)
const args = computed(() =>
  registered.value
    ? boundArgs(registered.value, selected.value)
    : purchase.value
      ? purchaseArgs(job.value?.purchaseStep, sku.value, quantity.value, reference.value, destination.value)
      : job.value
        ? stockArgs(job.value.tool, sku.value, quantity.value, original.value)
        : null,
)
const cancelling = computed(() => job.value?.tool === 'cancel_outbound')
const instructions = computed(() =>
  registered.value
    ? {
        hint: registered.value.policy.intent
          ? '请先核对商品和出库数量，确认后还需两名指定审核人复核。'
          : '从本版本获准的范围内选择查询条件。',
        why: '请完整选择所有获准参数后再继续',
        label: '核对本次内容',
      }
    : preparation(job.value?.tool ?? '', job.value?.purchaseStep),
)
const canChange = computed(() => can('enterprise.write') && (!cancelling.value || can('enterprise.cancel')))
const state = computed(() => {
  const value = receiptState(receipt.value?.status ?? '')
  if (receipt.value?.status === 'unknown' && receipt.value.businessStatus === 'done')
    return { ...value, hint: '企业已执行，仓储回执号仍待核对。请按原业务号查询，无需重复提交。' }
  if (purchase.value) {
    if (value.next === 'confirm')
      return {
        ...value,
        hint: receipt.value?.operationId
          ? '企业确认上次未受理。请核对原业务号和商品明细，确认后只重试当前步骤。'
          : '请核对采购单号、商品、数量和收货点。确认仅对本次' + stepLabel.value + '有效。',
      }
    if (value.next === 'dispatch')
      return {
        ...value,
        label: '已确认，等待执行',
        next: 'check',
        hint: '执行节点领取后才会办理。可稍后核对原单，无需再次提交。',
      }
    if (receipt.value?.businessStatus === 'not_delivered')
      return {
        ...value,
        label: '企业确认未受理',
        hint: '重试会沿用本步业务号并要求重新确认。已完成的步骤保留原回执。',
      }
  }
  if (cancelling.value && value.next === 'confirm')
    return { ...value, hint: '请核对要撤销的原出库单号。撤单与出库申请分别确认，各有独立业务号。' }
  if (job.value?.tool === 'get_outbound' && receipt.value?.status === 'succeeded')
    return { ...value, label: '查单完成', hint: '以下为查询时的企业状态。可按原出库业务号查看最新进度。' }
  return value
})
const authUrl = computed(() => authorizationLink(receipt.value?.url))
const authBlocked = computed(() => (authUrl.value ? '' : '请先核对原单，恢复有效授权地址后再继续'))
const finishBlocked = computed(() => {
  if (job.value?.files?.length)
    return can('models.use')
      ? '本任务带有附件，请继续分析附件并汇总回执，可能产生模型费用。'
      : '本任务带有附件，请先取得模型使用权限，再继续分析。'
  if (!job.value?.reviewPending) return ''
  return can('models.use')
    ? '本次办理有协作步骤，请选择“继续复核与汇总”。'
    : '本次办理有协作步骤，请先取得模型使用权限，再继续汇总。'
})
const title = computed(() => (job.value ? businessLabel(job.value.tool, job.value.registration) : '业务回执'))
const jobStates: Record<string, string> = {
  waiting: '待办理',
  confirm: '待确认',
  confirmation: '待确认',
  ready: '待发送',
  interaction_required: '待授权',
  enterprise_pending: '企业处理中',
  unknown: '待核对',
  receipt: '已收件',
  succeeded: '已完成',
  rejected: '未通过',
  cancelled: '已取消',
  failed: '失败',
  queued: '等待处理',
  running: '处理中',
}
async function refresh() {
  if (!jobId) {
    jobs.value = can('jobs.list') ? await businessJobs() : []
    return
  }
  const item = await businessJob(jobId, caseId)
  let result = item.callId ? await readReceipt({ id: item.callId }) : undefined
  if (
    result &&
    (result.jobId !== item.jobId ||
      result.tool !== item.tool ||
      (item.tool === 'purchase_fulfillment' && result.step !== item.purchaseStep))
  )
    throw Error('回执与本次任务不匹配，请返回任务列表核对。')
  const latest = result ? await businessJob(jobId, caseId) : item
  if (
    result &&
    item.tool === 'purchase_fulfillment' &&
    item.jobId === latest.jobId &&
    latest.tool === item.tool &&
    result.status === 'succeeded' &&
    !latest.callId &&
    latest.purchaseStep !== item.purchaseStep
  )
    result = undefined
  if (result && (latest.callId !== result.id || latest.tool !== result.tool))
    throw Error('任务已变更，请重新核对原单。')
  job.value = latest
  receipt.value = result
  locked.value = false
}
function verify(work: () => Promise<void>) {
  return run(async () => {
    locked.value = true
    try {
      await work()
    } catch (cause) {
      jobs.value = []
      receipt.value = undefined
      job.value = undefined
      throw cause
    }
  })
}
function reload() {
  searched.value = undefined
  return verify(refresh)
}
function clearLookup() {
  lookup.value = ''
  searched.value = undefined
}
function search() {
  const key = lookupType.value
  const number = lookup.value.trim()
  if (!number || busy.value) return
  return run(async () => {
    searched.value = undefined
    const row = await readReceipt(key === 'receiptId' ? { receiptId: number } : { operationId: number })
    if (key === lookupType.value && number === lookup.value.trim()) searched.value = row
  })
}
function act(
  action: 'prepare' | 'confirm' | 'reject' | 'dispatch' | 'continue' | 'resume' | 'finish' | 'retry',
) {
  if (!job.value || busy.value || locked.value) return
  if (purchase.value && (action === 'dispatch' || action === 'continue')) return
  if (action === 'retry' && !canRetry.value) return
  if (action === 'continue' && authBlocked.value) return
  if (action === 'finish' && finishBlocked.value) return
  const item = job.value
  return verify(async () => {
    if (action === 'prepare' && args.value) {
      await prepareCall(item, args.value)
      ui.dirty = false
    } else if (action === 'retry' || (action === 'finish' && caseId)) {
      await purchaseCommand(item, action, caseId)
    } else if (action === 'resume' || action === 'finish') {
      await resumeJob(item, action === 'finish')
      go('chat/job/' + item.jobId)
      return
    } else if (receipt.value && action !== 'prepare') await actOnReceipt(receipt.value, action)
    await refresh()
  })
}
onMounted(reload)
</script>
<template>
  <div class="p-page">
    <header class="p-heading">
      <div>
        <h1>{{ title }}</h1>
        <p>
          {{
            jobId
              ? '按同一任务逐步办理。刷新只核对进度，不会重新提交业务。'
              : '按业务号或仓储回执号，核对本人发起的申请和企业处理结果。'
          }}
        </p>
      </div>
      <div class="p-row">
        <Btn v-if="jobId" @click="go('business')"><ArrowLeft />全部回执</Btn>
        <Btn :why="wait" @click="reload"><RefreshCw />{{ jobId ? '核对原单' : '刷新' }}</Btn>
      </div>
    </header>
    <p v-if="error" class="p-error" role="alert">
      {{ error }} <template v-if="jobId && locked">请先核对原单，确认状态后再继续。</template>
    </p>
    <p v-if="success" class="p-success" role="status">{{ success }}</p>
    <template v-if="!jobId">
      <form class="p-panel p-row" @submit.prevent="search">
        <BaseSelect
          v-model:value="lookupType"
          aria-label="查单方式"
          @update:value="clearLookup"
          :options="[
            { value: 'operationId', label: '原业务号' },
            { value: 'receiptId', label: '仓储回执号' },
          ]"
        />
        <NInput
          v-model:value="lookup"
          maxlength="96"
          :placeholder="'输入完整' + lookupLabel"
          @input="searched = undefined"
          :input-props="{ id: 'business-number', 'aria-label': lookupLabel }"
        />
        <Btn
          type="primary"
          :why="wait || (!lookup.trim() && '请填写' + lookupLabel + '后查询')"
          @click="search"
          ><Search />查单</Btn
        >
      </form>
      <section class="p-panel p-stack" v-if="searched">
        <div class="p-between">
          <h2>{{ purchaseLabels[searched.step ?? ''] ?? businessSummaryLabel(searched.tool) }}回执</h2>
          <span class="p-badge">{{
            searched.status === 'unknown'
              ? '待核对'
              : (businessStates[searched.businessStatus ?? ''] ?? receiptState(searched.status).label)
          }}</span>
        </div>
        <p>企业业务号 {{ searched.operationId }}</p>
        <p v-if="searched.receiptId">仓储回执号 {{ searched.receiptId }}</p>
        <p v-else-if="searched.status === 'unknown' && searched.businessStatus === 'done'">
          企业已执行，仓储回执号仍待核对。无需重复提交。
        </p>
        <dl class="p-form">
          <div
            v-for="[label, value] in stockFields(searched.args, searched.tool === 'purchase_fulfillment')"
            :key="label"
          >
            <dt>{{ label }}</dt>
            <dd>{{ value }}</dd>
          </div>
        </dl>
        <Btn
          v-if="can('jobs.read') && searched.tool !== 'purchase_fulfillment'"
          @click="go('business/' + searched.jobId)"
          >查看当前进度<ArrowRight
        /></Btn>
      </section>
      <section v-if="can('jobs.list')" class="p-panel p-stack">
        <h2>最近业务</h2>
        <p class="p-muted" v-if="busy">正在读取业务记录…</p>
        <div class="p-between" v-else-if="!jobs.length && !error">
          <p class="p-muted">暂无记录。在对话中选择仓储工具，相关申请和回执会显示在这里。</p>
          <Btn v-if="can('jobs.submit') && can('agents.available')" @click="go('chat')">
            前往对话<ArrowRight />
          </Btn>
        </div>
        <Btn text class="entry" v-for="item in jobs" :key="item.jobId" @click="go('business/' + item.jobId)">
          <span
            ><strong>{{ businessSummaryLabel(item.tool) }}</strong
            ><small>{{ item.agentId }} · {{ new Date(item.updatedMs).toLocaleString('zh-CN') }}</small></span
          >
          <span class="p-badge">{{ jobStates[item.state] ?? '查看进度' }}</span><ArrowRight />
        </Btn>
      </section>
    </template>
    <template v-else-if="job">
      <section class="p-panel p-stack">
        <div class="p-between">
          <h2>{{ job.agentId }} 的{{ caseId ? '岗位事项' : '任务' }}</h2>
          <Btn v-if="caseId" @click="go('staff/' + job.staffId)">返回岗位<ArrowRight /></Btn>
          <Btn v-else-if="can('jobs.read')" @click="go('chat/job/' + jobId)">返回对话<ArrowRight /></Btn>
        </div>
        <p v-if="job.text" class="prompt">{{ job.text }}</p>
        <div v-if="purchase" class="p-row steps" aria-label="采购流程">
          <span
            v-for="(label, key) in purchaseLabels"
            :key="key"
            :aria-current="job.purchaseStep === key ? 'step' : undefined"
            >{{ label }}</span
          >
          <span class="p-muted">{{ jobStates[job.state] ?? '正在核对进度' }}</span>
        </div>
        <p class="p-muted">任务号 {{ job.jobId }}</p>
      </section>
      <section
        v-if="!receipt && job.state === 'waiting' && canChange"
        class="p-panel p-stack"
        @input="ui.dirty = true"
      >
        <h2>核对办理内容</h2>
        <p class="p-muted">{{ instructions.hint }}</p>
        <div v-if="registered" class="p-form">
          <label class="p-field" v-for="parameter in registered.parameters" :key="parameter.name">
            {{ fieldLabels[parameter.name] ?? parameter.name }}
            <BaseSelect
              v-model:value="selected[parameter.name]"
              @update:value="ui.dirty = true"
              :options="[
                { value: '', label: '请选择' },
                ...parameter.choices.map((value) => ({ value, label: value })),
              ]"
            />
          </label>
        </div>
        <div class="p-form" v-else-if="!purchase || job.purchaseStep === 'purchase'">
          <label class="p-field" v-if="purchase"
            >采购单号<NInput v-model:value="reference" maxlength="96" placeholder="企业采购参考号"
          /></label>
          <label class="p-field" v-if="purchase"
            >收货点<NInput v-model:value="destination" maxlength="96" placeholder="企业登记的收货点编码"
          /></label>
          <label v-if="job.tool === 'get_outbound' || cancelling" class="p-field"
            >{{ cancelling ? '要撤销的原出库单号' : '原业务号'
            }}<NInput v-model:value="original" maxlength="96"
          /></label>
          <label v-else class="p-field"
            >商品编码<NInput v-model:value="sku" maxlength="32" placeholder="填写企业商品编码"
          /></label>
          <label v-if="job.tool === 'submit_outbound' || purchase" class="p-field"
            >{{ purchase ? '采购数量' : '出库数量' }}<BaseNumber v-model="quantity" :min="1" :max="20"
          /></label>
        </div>
        <div class="p-actions">
          <Btn
            type="primary"
            :why="wait || (locked && '请先核对原单，确认状态后可继续') || (!args && instructions.why)"
            @click="act('prepare')"
            >{{ instructions.label }}</Btn
          >
        </div>
      </section>
      <section v-else-if="receipt" class="p-panel p-stack">
        <div class="p-between">
          <h2 class="p-row"><ShieldCheck class="mark" />{{ state.label }}</h2>
          <span class="p-badge" v-if="receipt.businessStatus">{{
            businessStates[receipt.businessStatus] ?? '待核对'
          }}</span>
        </div>
        <p>{{ state.hint }}</p>
        <p class="p-muted" v-if="registered?.policy.intent && receipt.status === 'ready'">
          请将原单号
          <code>{{ receipt.id }}</code>
          交给两名指定审核人，在网关授权页按号复核。两人均同意后，请在本人确认的有效期内提交。
        </p>
        <dl v-if="registered && !registered.policy.intent" class="p-form">
          <div v-for="parameter in registered.parameters" :key="parameter.name">
            <dt>{{ fieldLabels[parameter.name] ?? parameter.name }}</dt>
            <dd>{{ receipt.args?.[parameter.name] }}</dd>
          </div>
        </dl>
        <dl class="p-form">
          <div
            v-for="[label, value] in stockFields(
              registered && !registered.policy.intent ? undefined : receipt.args,
              purchase,
            )"
            :key="label"
          >
            <dt>{{ label }}</dt>
            <dd>{{ value }}</dd>
          </div>
          <div v-if="receipt.operationId">
            <dt>{{ cancelling ? '撤单业务号' : '企业业务号' }}</dt>
            <dd>{{ receipt.operationId }}</dd>
          </div>
          <div v-if="receipt.receiptId">
            <dt>仓储回执号</dt>
            <dd>{{ receipt.receiptId }}</dd>
          </div>
        </dl>
        <div v-if="receipt.result" class="result">
          <h3>企业回执</h3>
          <template v-if="registered && Array.isArray(receipt.result.rows)">
            <p v-if="!receipt.result.rows.length">核准范围内暂无记录</p>
            <dl v-for="(row, n) in receipt.result.rows" :key="n" class="p-form">
              <div v-for="field in registered.fields" :key="field">
                <dt>{{ fieldLabels[field] ?? field }}</dt>
                <dd>{{ row[field] }}</dd>
              </div>
            </dl>
          </template>
          <dl class="p-form">
            <div v-for="[label, value] in stockFields(receipt.result)" :key="label">
              <dt>{{ label }}</dt>
              <dd>{{ value }}</dd>
            </div>
          </dl>
        </div>
        <p v-if="!locked && state.next === 'continue' && !authUrl" class="p-error" role="alert">
          授权地址无效，请先核对原单。
        </p>
        <div v-if="!locked" class="p-actions">
          <template v-if="state.next === 'confirm' && can('enterprise.confirm') && canChange">
            <Btn :why="wait" @click="act('reject')">{{ cancelling ? '放弃撤单' : '取消申请' }}</Btn>
            <Btn type="primary" :why="wait" @click="act('confirm')">{{
              purchase ? '确认' + stepLabel : cancelling ? '确认撤单内容' : '确认出库内容'
            }}</Btn>
          </template>
          <Btn v-else-if="canRetry" type="primary" :why="wait" @click="act('retry')"
            >按原号重试{{ stepLabel }}</Btn
          >
          <Btn
            v-else-if="!purchase && state.next === 'dispatch' && canChange"
            type="primary"
            :why="wait"
            @click="act('dispatch')"
            >{{ cancelling ? '提交撤单' : '提交至企业' }}</Btn
          >
          <template v-else-if="state.next === 'continue' && canChange">
            <a v-if="authUrl" :href="authUrl" target="_blank" rel="noopener noreferrer"
              >前往企业授权 <ExternalLink
            /></a>
            <Btn type="primary" :why="wait || authBlocked" @click="act('continue')">已授权，继续办理</Btn>
          </template>
          <div
            v-else-if="receipt.status === 'succeeded' && job.state === 'receipt' && can('jobs.resume')"
            class="p-stack"
          >
            <p v-if="job.files?.length" class="p-muted">{{ finishBlocked }}</p>
            <p v-else-if="job.reviewPending" class="p-muted">
              本次任务有协作步骤。继续后会沿用已有复核结论，完成剩余步骤并汇总，可能产生模型费用。
              <template v-if="!can('models.use')">请先取得模型使用权限再继续。</template>
            </p>
            <p v-else-if="caseId" class="p-muted">
              按回执办结后，回到原岗位事项核验交付。此操作不会再次发货或调用模型。
            </p>
            <p v-else class="p-muted">
              按回执办结会直接使用本单结果，不再调用模型。让助手汇总会在原任务下发起一次新的模型调用，可能产生费用。
            </p>
            <div class="p-actions">
              <Btn v-if="!caseId && can('models.use')" :why="wait" @click="act('resume')"
                >{{ job.reviewPending ? '继续复核与汇总' : job.files?.length ? '继续分析附件' : '让助手汇总'
                }}<ArrowRight
              /></Btn>
              <Btn v-if="!finishBlocked" type="primary" :why="wait" @click="act('finish')">按回执办结</Btn>
            </div>
          </div>
        </div>
      </section>
      <p v-else-if="purchase && ['queued', 'running'].includes(job.state)" class="p-muted">
        正在准备采购步骤，完成后可核对原单并逐步确认。
      </p>
      <p v-else class="p-muted">当前任务没有待办理的业务，或缺少办理权限。请返回对话核对。</p>
    </template>
    <p v-else-if="busy" role="status">正在核对原单…</p>
  </div>
</template>
<style scoped>
.steps span {
  padding: 6px 12px;
  border-radius: 8px;
  color: var(--soft);
}
.steps [aria-current] {
  background: #f1eefb;
  color: var(--purple);
  font-weight: 600;
}
:deep(.entry) {
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 12px;
  text-align: left;
  border-top: 1px solid var(--line);
  padding: 14px 4px;
  white-space: normal;
}
:deep(.entry:hover) {
  color: var(--purple);
}
.entry small,
dt {
  display: block;
  color: var(--soft);
  font-size: 13px;
  margin-top: 5px;
}
dd {
  margin: 6px 0 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.result {
  border-top: 1px solid var(--line);
  padding-top: 18px;
}
.result h3 {
  font-size: 15px;
  margin-bottom: 12px;
}
.mark,
a {
  color: var(--purple);
}
a {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  text-decoration: underline;
}
.prompt {
  white-space: pre-wrap;
}
</style>
