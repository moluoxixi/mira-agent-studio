<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NTable } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, onMounted, ref } from 'vue'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { can, principal } from '../../../../../utils/request/platform.ts'
import { current, go, leave } from '../../../../../router/navigation.ts'
import { listCandidates } from '../../../../settings/team/public.ts'
import { yuan } from '../../../usage/public.ts'
import {
  categories,
  moment,
  pendingReason,
  protectChanges,
  useSubmission,
} from '../../composables/useRecords.ts'
import {
  listIncidents,
  inspectIncident,
  scanIncidents,
  assignIncident,
  resolveIncident,
  exportIncident,
} from '../../client.ts'

const { run, busy, error, success } = useOperation()
const submit = useSubmission()
const records = ref<Awaited<ReturnType<typeof listIncidents>>>([])
const detail = ref<Awaited<ReturnType<typeof inspectIncident>>>()
const scan = ref<Awaited<ReturnType<typeof scanIncidents>>>()
const candidates = ref<Awaited<ReturnType<typeof listCandidates>>>()
const recipient = ref('')
const decision = ref('')
const more = ref(false)
const mode = ref('active')
const visible = computed(() =>
  records.value.filter((item) => (item.state === 'resolved') === (mode.value === 'resolved')),
)
const steps: Record<string, string> = { tool: '企业操作', purchase: '采购', reserve: '预留', ship: '发货' }
const labels: Record<string, string> = {
  detected: '发现异常',
  open: '已登记',
  assigned: '已交接',
  resolved: '已办结',
  reviewed: '已复核',
  false_positive: '确认误报并结案',
  remediated: '已修复',
  follow_up: '继续跟进',
  restored: '已确认恢复服务',
  closed: '最终结案',
}
function status(state: string, latest?: string) {
  if (state === 'resolved') return latest === 'false_positive' ? '误报 · 已办结' : labels.resolved
  if (latest === 'reviewed') return '已复核 · 待决定'
  if (latest === 'remediated') return '已修复 · 待独立复核'
  if (latest === 'restored') return '已恢复 · 待结案'
  if (latest === 'follow_up') return '跟进中'
  return labels[state]
}
const currentStatus = computed(() => {
  const item = detail.value
  return item ? status(item.state, item.facts.at(-1)?.decision) : ''
})
const closing = computed(() => ['closed', 'false_positive'].includes(decision.value))
const decisionReason = computed(
  () => !detail.value?.allowedDecisions.includes(decision.value) && '请先选择当前可登记的处置进度。',
)
const timeline = computed(() => {
  const record = detail.value
  if (!record) return []
  const facts = record.facts.map((fact) => ({
    revision: fact.revision,
    time: moment(fact.occurredMs),
    label: labels[fact.decision] ?? '已记录处置',
  }))
  const occurrence = moment(record.occurredMs)
  if (record.facts[0]?.decision !== 'detected' || facts[0]?.time !== occurrence)
    facts.unshift({ revision: 0, time: occurrence, label: '异常发生' })
  return facts
})
const billing: Record<string, string> = {
  held: '已预留',
  sent: '等待结算',
  released: '已释放',
  settled: '已结算',
}
const pending = computed(() => busy.value && pendingReason)
protectChanges(() => !!recipient.value || !!decision.value)

async function list(after?: string) {
  const page = await listIncidents(after)
  more.value = page.length === 100
  records.value = after ? [...records.value, ...page] : page
}
async function inspect(id: string) {
  detail.value = undefined
  recipient.value = decision.value = ''
  detail.value = await inspectIncident(id)
  mode.value = detail.value.state === 'resolved' ? 'resolved' : 'active'
  candidates.value = undefined
  if (can('governance.assign') && can('spaces.candidates') && detail.value.state !== 'resolved')
    await moreMembers()
}
async function moreMembers() {
  const page = await listCandidates(candidates.value?.next)
  candidates.value = {
    ...page,
    items: [
      ...(candidates.value?.items ?? []),
      ...page.items.filter((item) => item.actor !== principal.value?.actor),
    ],
  }
}
async function refresh() {
  const id = detail.value?.incidentId ?? current.value.split('/')[1]
  detail.value = undefined
  if (can('governance.list')) await list()
  if (id && can('governance.inspect')) await inspect(id)
}
function resolve(assign: boolean) {
  const item = detail.value
  if (!item || (!assign && decisionReason.value)) return
  const fields = { incidentId: item.incidentId, expectedRevision: item.revision }
  const effect = closing.value ? '事项将移出待办。' : '事项仍保留在待办中。'
  if (
    !window.confirm(
      assign
        ? '交接给 ' + recipient.value + ' 后，你将不能再查看这项记录。确认交接？'
        : '登记“' +
            labels[decision.value] +
            '”？' +
            effect +
            '此操作只记录处置进度，不会改变原业务或服务状态。',
    )
  )
    return
  void run(
    async () => {
      if (assign) {
        await submit(assignIncident, { ...fields, toMember: recipient.value })
        detail.value = undefined
        recipient.value = decision.value = ''
      } else {
        await submit(resolveIncident, { ...fields, decision: decision.value })
        await inspect(item.incidentId)
      }
      if (can('governance.list')) await list()
    },
    assign ? '已交给指定成员。' : '已保存处置进度。' + effect,
  )
}
async function download() {
  if (!detail.value) return
  const { id, summary: s } = await submit(exportIncident, { incidentId: detail.value.incidentId })
  const text = [
    '导出编号 ' + id,
    '事项 ' + s.incidentId,
    '类型 ' + (categories[s.category] ?? s.category),
    '状态 ' + labels[s.state],
    '版本 ' + s.revision,
    '发生时间 ' + moment(s.occurredMs),
    '追踪编号 ' + s.traceId,
  ].join('\n')
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = '事项摘要-' + id + '.txt'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
onMounted(() => run(refresh))
</script>

<template>
  <div class="p-page" :aria-busy="busy">
    <div class="p-heading">
      <div>
        <h1>治理事项</h1>
        <p>核对异常影响，登记跟进和复核结果，确认处理完成后结案。</p>
      </div>
      <div class="p-row">
        <Btn
          v-if="principal?.space && can('capabilities.repair')"
          :why="pending"
          @click="go('catalog/health')"
          >核对目录异常</Btn
        >
        <Btn :why="pending" @click="leave() && run(refresh)">刷新</Btn>
        <Btn
          v-if="can('governance.scan')"
          type="primary"
          :why="pending"
          @click="
            run(async () => {
              scan = await submit(scanIncidents)
              if (can('governance.list')) await list()
            })
          "
          >检查异常</Btn
        >
      </div>
    </div>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <p v-if="success" class="p-success" role="status">{{ success }}</p>
    <p v-if="scan" class="p-muted">{{ moment(scan.scannedAt) }} · 新发现 {{ scan.created }} 项异常</p>
    <section v-if="detail" class="p-panel p-stack">
      <div class="p-between">
        <div class="p-row">
          <h2>{{ categories[detail.category] ?? detail.category }}</h2>
          <span class="p-badge">{{ currentStatus }}</span>
        </div>
        <Btn v-if="can('governance.export')" :why="pending" @click="run(download)">导出脱敏摘要</Btn>
      </div>
      <p class="p-muted">追踪编号 {{ detail.traceId }}</p>
      <p v-if="detail.expected != null">
        应有 {{ detail.expected }} 条事件，实际有 {{ detail.observed }} 条。请核对缺失时段。
      </p>
      <div v-if="detail.jobId" class="p-between">
        <p>关联本人任务 {{ detail.jobId }} · 助手版本 {{ detail.version }}</p>
        <Btn
          v-if="can('governance.trace')"
          :why="busy && pendingReason"
          @click="go('job-trace/' + detail.jobId)"
          >追溯整笔任务</Btn
        >
      </div>
      <p v-if="detail.submissionId">受理号 {{ detail.submissionId }}</p>
      <p v-if="detail.attemptId">
        告警时的执行编号 {{ detail.attemptId }}<span v-if="detail.stepId"> · {{ steps[detail.stepId] }}</span>
      </p>
      <p v-if="detail.alertId">预算预警 {{ detail.alertId }} · 费用索引 {{ detail.reference }}</p>
      <p v-if="detail.callId">
        企业调用 {{ detail.callId }}<span v-if="detail.operationId"> · 原单 {{ detail.operationId }}</span>
        <span v-if="detail.stepId && !detail.attemptId">
          · {{ steps[detail.stepId] }} · 未能确定执行编号</span
        >
      </p>
      <div v-for="charge in detail.charges" :key="charge.reference" class="p-stack">
        <p>
          {{ charge.purpose }} · {{ billing[charge.state] ?? charge.state }} · 价格版本
          {{ charge.priceRevision }}
        </p>
        <p>
          预留 {{ yuan(charge.maximumE8) }} 元<span v-if="charge.actualE8 != null">
            · 实际费用 {{ yuan(charge.actualE8) }} 元</span
          >
        </p>
        <p class="p-muted">费用索引 {{ charge.reference }}</p>
      </div>
      <ol class="timeline">
        <li v-for="fact in timeline" :key="fact.revision">
          <time>{{ fact.time }}</time>{{ fact.label }}
        </li>
      </ol>
      <div v-if="detail.state !== 'resolved'" class="p-grid">
        <div v-if="can('governance.assign')" class="p-stack">
          <label class="p-field"
            >交接给有处置权限的成员
            <BaseSelect
              v-if="candidates"
              v-model:value="recipient"
              :options="[
                { value: '', label: '选择在职成员' },
                ...candidates.items.map((item) => ({ value: item.actor, label: item.actor })),
              ]"
            />
            <TrimInput v-else v-model="recipient" placeholder="填写企业成员编号" />
          </label>
          <p class="p-muted">交接时会核对接手人当前的查看和处置权限。权限不足时，事项仍由你负责。</p>
          <div class="p-actions">
            <Btn v-if="candidates?.next" :why="pending" @click="run(moreMembers)">更多成员</Btn>
            <Btn
              :why="pending || (!recipient && '请选择接手人，交接时将检查对方权限。')"
              @click="resolve(true)"
              >确认交接</Btn
            >
          </div>
        </div>
        <div v-if="can('governance.resolve')" class="p-stack">
          <p v-if="detail.independentReviewRequired" class="p-muted">
            你登记了修复，请交接给其他成员独立复核。没有交接权限时，请联系管理员。
          </p>
          <label v-if="detail.allowedDecisions.length" class="p-field"
            >处置进度<BaseSelect
              v-model:value="decision"
              :options="[
                { value: '', label: '请选择处置进度' },
                ...detail.allowedDecisions.map((key) => ({ value: key, label: labels[key] })),
              ]"
          /></label>
          <p v-if="decision === 'remediated'" class="p-muted">登记修复后需交接给其他成员独立复核。</p>
          <p v-else-if="decision && !closing" class="p-muted">登记后仍需跟进或明确结案。</p>
          <div v-if="detail.allowedDecisions.length" class="p-actions">
            <Btn type="primary" :why="pending || decisionReason" @click="resolve(false)">{{
              closing ? '确认结案' : '登记进度'
            }}</Btn>
          </div>
        </div>
      </div>
    </section>
    <section v-if="can('governance.list')" class="p-panel p-stack">
      <nav aria-label="事项状态" class="p-tabs">
        <Btn text :aria-pressed="mode === 'active'" :why="pending" @click="mode = 'active'">待我处置</Btn>
        <Btn text :aria-pressed="mode === 'resolved'" :why="pending" @click="mode = 'resolved'">已办结</Btn>
      </nav>
      <div v-if="visible.length" class="p-table">
        <NTable>
          <thead>
            <tr>
              <th>事项</th>
              <th>状态</th>
              <th>更新时间</th>
              <th>追踪编号</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in visible" :key="item.incidentId">
              <td>{{ categories[item.category] ?? item.category }}</td>
              <td>{{ status(item.state, item.latest) }}</td>
              <td>{{ moment(item.updatedMs) }}</td>
              <td>
                <code>{{ item.traceId.slice(0, 12) }}</code>
              </td>
              <td>
                <Btn
                  v-if="can('governance.inspect')"
                  :why="pending"
                  @click="leave() && run(() => inspect(item.incidentId))"
                  >查看事项</Btn
                >
              </td>
            </tr>
          </tbody>
        </NTable>
      </div>
      <p v-else-if="!busy" class="p-muted">当前列表没有匹配的事项。</p>
      <Btn v-if="more" :why="pending" @click="run(() => list(records.at(-1)?.incidentId))">更多事项</Btn>
    </section>
  </div>
</template>

<style scoped>
.timeline {
  margin: 0 0 0 5px;
  padding: 0;
  list-style: none;
}
.timeline li {
  padding: 0 0 15px 18px;
  position: relative;
  border-left: 1px solid var(--line);
  display: flex;
  flex-wrap: wrap;
  gap: 5px 18px;
}
.timeline li:last-child {
  padding-bottom: 0;
  border-color: transparent;
}
.timeline li::before {
  content: '';
  position: absolute;
  left: -5px;
  top: 5px;
  height: 9px;
  width: 9px;
  border-radius: 50%;
  background: var(--purple);
}
time {
  font-size: 13px;
  color: var(--soft);
  font-variant-numeric: tabular-nums;
}
</style>
