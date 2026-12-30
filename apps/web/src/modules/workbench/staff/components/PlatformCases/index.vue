<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NCheckbox, NInput } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, onMounted, ref } from 'vue'
import { ArrowRight, Plus, RefreshCw } from '@lucide/vue'
import { can } from '../../../../../utils/request/platform.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { ui } from '../../../../../composables/useUi.ts'
import { go, leave } from '../../../../../router/navigation.ts'
import { staffCase, type Commit } from '../../client.ts'
import { formatTime, statuses, roleLabel, type Employee, type CaseFile } from '../../plan.ts'
import { measuredTime } from '../../costs.ts'
import PlatformCaseCost from '../PlatformCaseCost/index.vue'
const props = defineProps<{
  employee: Employee
  manager: boolean
  wait: string
  commit: Commit
  linkedCase?: string
}>()
defineEmits<{ profile: [] }>()
const { busy, error, run } = useOperation()
const wait = computed(() => props.wait || (busy.value ? '正在读取事项，请稍后再操作' : ''))
const file = ref<CaseFile>()
const mode = ref<'open' | 'supply' | 'continue' | 'verify' | 'close'>()
const text = ref(''),
  role = ref(''),
  memory = ref(false)
const available = computed(() =>
  props.employee.assignments.filter((a) => a.mode === 'delegated' || props.manager),
)
const purchase = ref(false)
const canPurchase = computed(
  () =>
    mode.value === 'open' &&
    props.manager &&
    can('enterprise.write') &&
    can('enterprise.receipt') &&
    props.employee.state === 'active' &&
    available.value.some((a) => a.assignmentId === role.value && a.mode === 'position' && a.purchase),
)
const labels = {
  open: '新建交办',
  supply: '补充资料',
  continue: '继续办理',
  verify: '核验并结案',
  close: '人工结案',
}
const events: Record<string, string> = {
  open: '交办',
  continue: '续办',
  supply: '补件',
  verify: '核验通过',
  close: '人工结案',
}
const needsEvidence = computed(() => mode.value === 'verify' || mode.value === 'close')
const reviewMinutes = ref('')
const trackTime = computed(
  () => mode.value === 'verify' && props.manager && file.value && !file.value.trial && !file.value.personal,
)
const invalidTime = computed(
  () => trackTime.value && !!reviewMinutes.value && measuredTime(reviewMinutes.value) === undefined,
)
const canClose = computed(
  () =>
    file.value?.state === 'human' &&
    (props.manager || props.employee.assignments.some((item) => item.mode === 'delegated')),
)
function cancel() {
  ui.dirty = false
  mode.value = undefined
  text.value = ''
  memory.value = false
  purchase.value = false
  reviewMinutes.value = ''
}
function start(op: NonNullable<typeof mode.value>) {
  if (op === 'close' && !canClose.value) return
  if (!leave()) return
  cancel()
  if (op === 'open') {
    file.value = undefined
    role.value = available.value[0]?.assignmentId ?? ''
  }
  mode.value = op
}
function view(id: string) {
  if (!leave()) return
  cancel()
  file.value = undefined
  void run(async () => {
    const item = await staffCase(id)
    if (item.staffId !== props.employee.staffId) throw Error('事项已变更，请刷新后查看。')
    file.value = item
  })
}
onMounted(() => {
  if (props.linkedCase) view(props.linkedCase)
})
async function save() {
  const op = mode.value
  if (!op || wait.value || !text.value.trim() || invalidTime.value) return
  const staffId = props.employee.staffId,
    entry = file.value
  const body =
    op === 'open'
      ? {
          staffId,
          assignmentId: role.value,
          expectedRevision: 0,
          text: text.value,
          useMemory: memory.value,
          ...(canPurchase.value && purchase.value ? { tool: 'purchase_fulfillment' } : {}),
        }
      : {
          caseId: entry!.caseId,
          expectedRevision: entry!.revision,
          ...(needsEvidence.value ? { evidence: text.value } : { text: text.value, useMemory: memory.value }),
          ...(op === 'verify' ? { staffId, jobId: entry!.jobId } : {}),
          ...(trackTime.value && reviewMinutes.value ? { reviewMs: measuredTime(reviewMinutes.value) } : {}),
        }
  const reply = await props.commit(
    ('cases/' + op) as 'cases/open' | 'cases/supply' | 'cases/continue' | 'cases/verify' | 'cases/close',
    body,
    labels[op] + '已登记。',
  )
  if (reply?.caseId) {
    cancel()
    view(reply.caseId)
  }
}
</script>
<template>
  <div class="p-stack">
    <div class="p-between">
      <strong>可见事项 · {{ employee.cases.length }}</strong>
      <Btn
        v-if="['trial', 'active'].includes(employee.state) && available.length"
        type="primary"
        :why="wait"
        @click="start('open')"
        ><Plus />{{ employee.state === 'trial' ? '试岗交办' : '新建交办' }}</Btn
      >
      <Btn
        v-else-if="['trial', 'active'].includes(employee.state) && can('staff.assign')"
        :why="wait"
        @click="$emit('profile')"
        >先绑定派工<ArrowRight
      /></Btn>
    </div>
    <p role="alert" class="p-error" v-if="error">{{ error }}</p>
    <p v-if="employee.state === 'trial'" class="p-muted">
      试岗仅限主管派工。核验交付后，由管理员在档案中确认上岗。
    </p>
    <p v-if="!employee.cases.length && !mode" class="p-muted">
      暂无可跟进的事项。交办后可在这里核验结果、补件或续办。
    </p>
    <label class="p-field" v-if="employee.cases.length">
      选择事项
      <BaseSelect
        :value="file?.caseId ?? null"
        placeholder="按事项号查看办理记录"
        @update:value="view($event)"
        :options="[
          ...employee.cases.map((c) => ({
            value: c.caseId,
            label: (c.trial ? '试岗' : '日常') + ' · ' + (statuses[c.state] ?? '查看进度') + ' · ' + c.caseId,
          })),
        ]"
      />
    </label>
    <template v-if="file">
      <div class="p-between">
        <strong>{{ statuses[file.state] }} · 第 {{ file.rounds.length }} 轮</strong>
        <Btn :why="wait" @click="view(file.caseId)"><RefreshCw />查看最新进展</Btn>
      </div>
      <p class="p-muted">办理截止 {{ formatTime(file.dueMs) }}（北京时间）</p>
      <PlatformCaseCost
        v-if="manager && !file.personal && can('budget.ledger')"
        :key="file.caseId"
        :case-id="file.caseId"
      />
      <div v-if="file.purchase && can('enterprise.receipt')" class="p-row">
        <Btn :why="wait" @click="go('business/staff/' + file.caseId)">核对采购与发货<ArrowRight /></Btn>
        <span v-if="file.purchase.retryable" class="p-muted">企业确认未受理，请按原业务号重试。</span>
      </div>
      <div v-if="file.answer" class="answer">
        <strong>本轮交付</strong>
        <p>{{ file.answer }}</p>
      </div>
      <p v-else-if="file.answerDigest" class="p-muted">
        已收到交付，查看正文和核验还需要当前交付内容的阅读权限。
      </p>
      <details>
        <summary>办理记录 · {{ file.actions.length }}</summary>
        <ol>
          <li v-for="event in file.actions" :key="event.action + event.jobId + event.createdMs">
            <strong>{{ events[event.action] ?? '处理' }} · {{ event.actor }}</strong>
            <small>{{ formatTime(event.createdMs) }} · 任务号 {{ event.jobId }}</small>
            <p v-if="event.evidence">核验依据　{{ event.evidence }}</p>
          </li>
        </ol>
      </details>
      <div v-if="!mode" class="p-row">
        <template v-if="['failed', 'review'].includes(file.state) && !file.purchase?.retryable">
          <Btn
            :why="wait || (Date.now() >= file.dueMs && '本事项已过期，请核对原结果后另行交办')"
            @click="start('supply')"
            >补充资料</Btn
          >
          <Btn
            :why="wait || (Date.now() >= file.dueMs && '本事项已过期，请核对原结果后另行交办')"
            @click="start('continue')"
            >继续办理</Btn
          >
          <Btn
            v-if="file.state === 'review' && file.answer && can('jobs.read')"
            type="primary"
            :why="wait"
            @click="start('verify')"
            >核验并结案</Btn
          >
        </template>
        <Btn v-if="canClose" type="primary" :why="wait" @click="start('close')">人工结案</Btn>
      </div>
    </template>
    <section class="p-stack" v-if="mode" @input="ui.dirty = true">
      <h3>{{ labels[mode] }}</h3>
      <label v-if="mode === 'open'" class="p-field"
        >执行身份与助手版本<BaseSelect
          v-model:value="role"
          @update:value="
            () => {
              purchase = false
              ui.dirty = true
            }
          "
          :options="available.map((a) => ({ value: a.assignmentId, label: roleLabel(a) }))"
      /></label>
      <label class="p-field"
        >{{ needsEvidence ? '核实依据' : '本轮办理要求'
        }}<NInput
          type="textarea"
          :rows="4"
          v-model:value="text"
          :maxlength="needsEvidence ? 2000 : 16000"
          :placeholder="needsEvidence ? '说明实际核对的材料与结论' : '仅填写本轮需要处理的信息'"
        />
      </label>
      <NCheckbox v-if="canPurchase" v-model:checked="purchase" @update:checked="ui.dirty = true"
        >按岗位授权办理采购、预留和发货</NCheckbox
      >
      <p v-if="canPurchase && purchase" class="p-muted">
        每一步都需主管确认。交办后在本事项中核对原单和执行结果。
      </p>
      <NCheckbox
        v-if="!needsEvidence && can('staff.memory')"
        v-model:checked="memory"
        @update:checked="ui.dirty = true"
        >允许使用当前身份范围内经核实的记忆</NCheckbox
      >
      <label v-if="trackTime" class="p-field"
        >各轮人工处理总用时（分钟，可选）
        <TrimInput
          v-model="reviewMinutes"
          placeholder="含补件与核验用时"
          :input-props="{ inputmode: 'decimal' }"
        />
        <small class="p-muted">请按实际记录填写，最多三位小数。留空时不估算节省时间。</small>
      </label>
      <p v-if="mode === 'supply' || mode === 'continue'" class="p-muted">
        下一轮使用独立任务，默认不带入上轮回答。
      </p>
      <div class="p-actions">
        <Btn :why="wait" @click="cancel">取消</Btn>
        <Btn
          type="primary"
          :why="
            wait ||
            (invalidTime && '请填写非负分钟数，最多三位小数，或留空') ||
            (!text.trim() && (needsEvidence ? '请填写核实依据' : '请填写办理要求')) ||
            (mode === 'open' && !role && '请先选择有效派工')
          "
          @click="save"
          >{{ labels[mode] }}</Btn
        >
      </div>
    </section>
  </div>
</template>
<style scoped>
.answer {
  background: #f7f8fb;
  border-radius: 9px;
  padding: 16px;
}
.answer p {
  white-space: pre-wrap;
  line-height: 1.75;
  margin-top: 9px;
}
summary {
  cursor: pointer;
  color: var(--accent);
}
ol {
  padding-left: 20px;
}
li {
  padding-top: 12px;
}
li small {
  display: block;
  color: var(--soft);
  margin: 6px 0;
}
</style>
