<script setup lang="ts">
import { continuationNotice } from '../../continuation'
import { save } from '../../actions'
import { staffApi } from '../../client'
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from 'vue'
import {
  CircleCheck,
  Download,
  Clock3,
  UserRoundCheck,
  ChevronRight,
  RefreshCw,
  FileText,
  AlarmClock,
  Network,
  NotebookPen,
} from '@lucide/vue'
import { team, state } from '../../../../../composables/useSession'
import { dateTime, dateInput } from '../../../../../utils/time'
import { go } from '../../../../../router/navigation'
import { publish } from '../../../../../permissions/access'
import { intoClipboard } from '../../../../../composables/useUi'
import { downloadFile } from '../../../../../utils/files/download'
import type { Badge } from '@mira/contracts/staff'
import { type EmployeeView, type CaseDetail, finalCase } from '@mira/domain/staff'
import { jobLabel } from '@mira/domain/web'
import { pendingReceipt, progressLabel } from '@mira/domain/business'
import { sandboxNames } from '@mira/domain/execution'
import { canAssign, caseStatus, pending, stopped } from '../../presentation'
import Modal from '../../../../../components/Modal/index.vue'
import { JobSteps } from '../../../tasks/ui'
import { Answer } from '../../../chat/ui'
import ContinueCase from '../ContinueCase/index.vue'
import MemoryForm from '../MemoryForm/index.vue'

const isolationState = {
  creating: '正在创建工作区',
  active: '工作区运行中',
  released: '工作区已回收',
  'cleanup-pending': '等待核实回收',
  failed: '创建失败',
}
const props = defineProps<{ id: string; employee: EmployeeView; colleagues: Badge[] }>()
const emit = defineEmits<{ close: []; changed: [] }>()
const t = team.value.id,
  who = state.value.me.id
const entry = ref<CaseDetail>()
const error = ref(''),
  refreshing = ref(false)
const reason = ref(''),
  receipt = ref(''),
  title = ref(''),
  target = ref(''),
  when = ref(''),
  agent = ref('')
const box = ref<HTMLElement>()
const actions = {
  close: '确认结案',
  take: '人工接管',
  wait: '等待并提醒',
  note: '添加记录',
  reopen: '重开事项',
  offer: '邀请协办',
  withdraw: '撤回协办',
  decline: '退回协办',
  accept: '接受并办理',
  cancel: '取消事项',
}
type Mode = keyof typeof actions
const mode = ref<Mode>(),
  running = ref(false),
  remembering = ref(false)
const busy = computed(() => pending() || (refreshing.value ? '正在读取最新状态' : ''))
const open = computed(() => entry.value && !finalCase(entry.value.status))
const continuationNotes = computed(
  () => entry.value?.outputs.map((result, i, all) => continuationNotice(all[i - 1], result)) || [],
)
const output = computed(() => entry.value?.outputs.at(-1))
const help = computed(
  () =>
    props.employee.manage &&
    props.employee.status === 'active' &&
    entry.value?.lane === 'post' &&
    !entry.value?.from,
)
const actionLabel = computed(() =>
  mode.value === 'withdraw' && entry.value?.accepted ? '结束等待' : mode.value ? actions[mode.value] : '',
)
const reasonTitle = computed(() =>
  mode.value === 'close'
    ? '请填写核验依据，例如回执版本、业务单号和处理结论'
    : mode.value === 'offer'
      ? '仅填写对方可以看到的工作内容'
      : mode.value === 'wait'
        ? '在等待什么，下一步要做什么'
        : mode.value === 'note'
          ? '补充事实或进展'
          : '填写处理原因',
)
const canSubmit = computed(() => {
  if (busy.value) return busy.value
  if (mode.value === 'accept') return agent.value ? '' : '请选择办理这项工作的 Agent'
  if (mode.value === 'withdraw' || mode.value === 'take') return ''
  if (!reason.value.trim()) return reasonTitle.value
  if (mode.value === 'offer' && (!target.value || !title.value.trim())) return '请指定协办员工并填写交办标题'
  if (
    ['offer', 'reopen', 'wait'].includes(mode.value || '') &&
    (!when.value || Date.parse(when.value) <= Date.now())
  )
    return '请选择未来时间'
  if (entry.value?.parent && ['close', 'cancel'].includes(mode.value || '') && !receipt.value.trim())
    return '请填写可回传的处理结果'
  return ''
})
let interval: number | undefined,
  disposed = false
async function load() {
  if (refreshing.value || disposed) return
  refreshing.value = true
  try {
    const c = await staffApi(t, who).detail(props.employee.id, props.id)
    if (disposed) return
    if (entry.value && entry.value.rev !== c.rev) {
      emit('changed')
      if (mode.value || running.value || remembering.value) return
    }
    entry.value = c
    error.value = ''
  } catch (e) {
    error.value = (e as Error).message
    entry.value = undefined
    mode.value = undefined
  } finally {
    refreshing.value = false
  }
}
onMounted(() => {
  void load()
  interval = window.setInterval(() => {
    if (!document.hidden && !mode.value && !running.value && !remembering.value) void load()
  }, 2500)
})
onBeforeUnmount(() => {
  disposed = true
  window.clearInterval(interval)
})
function downloadOriginal(id: string, index: number) {
  return downloadFile(
    'original',
    { kind: 'attachment', id, index },
    () =>
      !disposed &&
      !!entry.value?.outputs.some(
        (j) => j.id === id && !j.hidden && !j.attachmentDenied && j.originalSlots?.includes(index),
      ),
  )
}
async function select(k?: Mode) {
  mode.value = k
  reason.value = receipt.value = title.value = ''
  target.value = props.colleagues[0]?.id || ''
  agent.value = props.employee.abilities.find((a) => a.ready)?.id || ''
  when.value = dateInput(Date.now() + (k === 'wait' ? 3600000 : 86400000))
  await nextTick()
  if (k) box.value?.querySelector<HTMLElement>('textarea,select,button')?.focus()
}
async function complete() {
  running.value = remembering.value = false
  emit('changed')
  await select()
  await load()
}
async function submit() {
  const c = entry.value,
    k = mode.value
  if (!k || !c || canSubmit.value) return
  const result = await save(
    {
      op: k,
      id: c.id,
      staff: c.staff,
      staffRev: props.employee.rev,
      rev: c.rev,
      note: reason.value,
      text: reason.value,
      receipt: receipt.value,
      agent: agent.value,
      target: target.value,
      title: title.value,
      deadline: Date.parse(when.value),
      remindAt: Date.parse(when.value),
    },
    '已更新事项',
  )
  if (result) await complete()
}
</script>
<template>
  <Modal title="事项详情" :exit="() => emit('close')" :width="708">
    <div v-if="entry" class="work-detail stack">
      <div>
        <div class="row wrap">
          <span class="chip purple">{{ entry.lane === 'post' ? '岗位工作' : '个人委托' }}</span><strong>{{
            employee.name
          }}</strong
          ><small v-if="entry.from">来自 {{ entry.from }}</small
          ><span class="push state-dot" :class="{ live: entry.status === 'closed' }">{{
            caseStatus(entry)
          }}</span>
        </div>
        <h2>{{ entry.title }}</h2>
        <div class="row wrap hint">
          <Clock3 :size="14" />截止 {{ dateTime(entry.deadline)
          }}<span v-if="entry.escalated" class="danger-text">已超时提醒</span
          ><span v-if="entry.remindAt">下次提醒 {{ dateTime(entry.remindAt) }}</span>
        </div>
        <button
          class="text-btn hint"
          @click="intoClipboard(entry.id)"
          :aria-label="'复制事项编号 ' + entry.id"
        >
          事项编号 · {{ entry.id }} · 复制
        </button>
        <p v-if="entry.event" class="hint">业务事件 · {{ entry.event.source }} · {{ entry.event.id }}</p>
        <p class="task-content">{{ entry.instruction }}</p>
      </div>
      <p v-if="entry.child" class="info">
        {{
          entry.accepted
            ? '对方已接单，正在等待回执。结束等待后，对方可继续独立办理。'
            : '已发出邀请，等待对方接单。接单前可以撤回。'
        }}
      </p>
      <section v-for="(j, i) in entry.outputs" :key="j.id" class="result">
        <div class="row wrap">
          <strong>第 {{ i + 1 }} 轮 · {{ j.title }} v{{ j.v }}</strong
          ><span class="push hint">{{ progressLabel(j) || jobLabel[j.status] }}</span>
        </div>
        <p v-if="j.hidden" class="hint">岗位授权或版本已变动，旧结果已封存。</p>
        <template v-else>
          <p v-if="continuationNotes[i]" class="info warn" role="status">{{ continuationNotes[i] }}</p>
          <p v-else-if="j.continued" class="hint">本轮已引用上一轮结果作为参考。</p>
          <p v-if="j.useMemory === false" class="hint">本轮未读取长期记忆。</p>
          <details v-else-if="j.memoryReferences?.length">
            <summary>
              本轮选用的{{ entry.lane === 'post' ? '岗位记忆' : '个人记忆' }} ·
              {{ j.memoryReferences.length }} 条
            </summary>
            <p v-for="(memory, index) in j.memoryReferences" :key="index" class="task-content">
              {{ index + 1 }}. {{ memory ?? '这条记忆已更新或删除，旧内容不再展示。' }}
            </p>
          </details>
          <template v-if="j.originalSlots?.length">
            <div v-for="(file, index) in j.files" :key="index" class="row wrap hint">
              <span class="task-content">附件 · {{ file }}</span>
              <Btn
                v-if="j.originalSlots.includes(index)"
                class="secondary sm"
                :why="j.attachmentDenied"
                @click="downloadOriginal(j.id, index)"
                ><Download />下载原件</Btn
              >
            </div>
          </template>
          <div v-else-if="j.files?.length" class="hint">附件 · {{ j.files.join('、') }}</div>
          <details v-if="j.operation">
            <summary>MCP 操作 · {{ j.operationName || '已确认的操作' }}</summary>
            <pre class="preview-text">{{ JSON.stringify(j.operation.args, null, 2) }}</pre>
          </details>
          <div class="hint" v-if="j.status === 'scheduled'">计划于 {{ dateTime(j.due) }} 执行</div>
          <div class="row wrap" v-if="j.status === 'approval'">
            {{
              j.assignedReviewer
                ? '等待' +
                  (team.members.find((m) => m.id === j.assignedReviewer)?.name || '指定审批人') +
                  '审批'
                : '等待管理员分配审批人'
            }}
            <span v-if="j.deadline"> · {{ dateTime(j.deadline) }} 前处理</span>
            <button v-if="publish" class="text-btn" @click="go('tasks/review')">
              查看任务中心<ChevronRight />
            </button>
          </div>
          <p v-if="j.error" class="danger-text">{{ j.error }}</p>
          <JobSteps
            :job="j"
            :controls="(entry.status === 'working' && entry.job === j.id) || j.canRetry"
            @changed="complete"
          />
          <div v-if="j.suggestion" class="info">
            <strong>经验建议 · 尚未保存</strong>
            <p class="task-content">{{ j.suggestion }}</p>
            <Btn
              v-if="output?.id === j.id"
              class="text-btn"
              :why="busy || stopped(employee)"
              @click="remembering = true"
              >核对并记录</Btn
            >
          </div>
          <Answer v-if="j.answer" :text="j.answer" />
          <details v-for="(d, index) in j.evidence" :key="index">
            <summary>{{ d.name }}</summary>
            <p class="task-content">{{ d.text }}</p>
          </details>
          <div v-if="j.isolation" class="hint">
            {{ j.isolation.provider ? sandboxNames[j.isolation.provider] : '独立工作区' }}
            <template v-if="j.isolation.policyChecked"> · 隔离检查通过</template>
            <template v-if="j.isolation.harnessCompleted">
              · {{ j.isolation.engine === 'codex' ? 'Codex' : 'DSH' }} 已完成 ·
              {{ j.isolation.rounds || 1 }} 轮</template
            >
            · {{ isolationState[j.isolation.state] }}
          </div>
          <div class="row wrap" v-if="j.runId">
            <small>运行编号 · {{ j.runId }}</small>
            <button class="text-btn" v-if="publish" @click="go('runs/' + j.runId + '/' + t)">
              查看调用链<ChevronRight />
            </button>
          </div>
        </template>
      </section>
      <div v-if="mode" ref="box" class="staff-action stack">
        <h3>{{ actionLabel }}</h3>
        <p v-if="mode === 'take' || mode === 'cancel'" class="info warn">
          未完成的自动执行将停止。若已发起外部操作，请先核对实际状态，系统不会自动撤回。
        </p>
        <p v-if="mode === 'withdraw'">
          {{
            entry.accepted ? '确认不再接收回执？对方仍会保留并办理该事项。' : '确认撤回尚未接单的协办邀请？'
          }}
        </p>
        <label class="field" v-if="mode === 'accept'"
          ><span>使用本岗位授权的 Agent</span
          ><select v-model="agent">
            <option v-for="a in employee.abilities.filter((a) => a.ready)" :key="a.id" :value="a.id">
              {{ a.name }}
            </option>
          </select></label
        >
        <template v-if="mode === 'offer'">
          <p class="hint">对方只能收到下面单独填写的标题和工作内容，不会获得原事项、记忆或附件。</p>
          <label class="field"
            ><span>协办员工</span
            ><select v-model="target">
              <option v-for="d in colleagues" :key="d.id" :value="d.id">
                {{ d.name }} · {{ d.department }} / {{ d.title }}
              </option>
            </select></label
          >
          <label class="field"><span>协办标题</span><input v-model="title" maxlength="80" /></label>
        </template>
        <label v-if="['wait', 'offer', 'reopen'].includes(mode)" class="field"
          ><span>{{ mode === 'wait' ? '提醒时间' : '截止时间' }}</span
          ><input type="datetime-local" v-model="when"
        /></label>
        <label class="field" v-if="!['accept', 'withdraw', 'take'].includes(mode)"
          ><span>{{ reasonTitle }}</span>
          <textarea
            v-model="reason"
            rows="3"
            :maxlength="['note', 'cancel', 'close'].includes(mode) ? 1000 : 500"
          />
        </label>
        <label class="field" v-if="entry.parent && ['close', 'cancel'].includes(mode)"
          ><span>只将以下内容作为回执发给 {{ entry.from }}</span
          ><textarea v-model="receipt" rows="2" maxlength="500" />
        </label>
        <p v-if="mode === 'decline'" class="hint">退回原因将回传给发起岗位。</p>
        <div class="row wrap">
          <button class="secondary push" @click="select()">返回</button
          ><Btn :class="mode === 'cancel' ? 'negative' : 'primary'" :why="canSubmit" @click="submit">{{
            actionLabel
          }}</Btn>
        </div>
      </div>
      <div v-else class="row wrap">
        <template v-if="open && entry.status !== 'offered'">
          <button v-if="entry.status !== 'working' && !entry.child" class="secondary" @click="select('wait')">
            <AlarmClock />等待并提醒
          </button>
          <button
            v-if="!entry.child && help && entry.status !== 'working'"
            class="secondary"
            @click="select('offer')"
            v-show="colleagues.length"
          >
            <Network />邀请协办
          </button>
          <button v-if="entry.child" class="secondary" @click="select('withdraw')">
            {{ entry.accepted ? '结束等待' : '撤回协办' }}
          </button>
          <button v-if="!entry.child && entry.status !== 'human'" class="secondary" @click="select('take')">
            <UserRoundCheck />人工接管
          </button>
          <button class="secondary" @click="select('note')"><FileText />添加记录</button>
          <button v-if="!entry.child" class="text-btn danger-text" @click="select('cancel')">取消事项</button>
        </template>
        <button
          v-if="!stopped(employee) && entry.status !== 'offered'"
          class="text-btn"
          @click="remembering = true"
        >
          <NotebookPen />记录经验
        </button>
      </div>
      <section>
        <div class="row">
          <h3 class="grow">办理记录</h3>
          <Btn class="ico" tip="刷新办理记录" :why="busy" @click="load"><RefreshCw /></Btn>
        </div>
        <ol>
          <li v-for="(event, i) in [...entry.events].reverse()" :key="i">
            <div class="row wrap">
              <b>{{ event.action }}</b><small>{{ event.by }}</small
              ><small class="push">{{ dateTime(event.at) }}</small>
            </div>
            <p v-if="event.note">{{ event.note }}</p>
          </li>
        </ol>
      </section>
    </div>
    <div v-else-if="error" class="row wrap">
      <p class="danger-text">{{ error }}</p>
      <button class="text-btn" @click="load">重试</button>
    </div>
    <p v-else>正在读取事项…</p>
    <template #footer>
      <button class="secondary" @click="emit('close')">关闭</button>
      <template v-if="entry && !mode">
        <template v-if="entry.status === 'offered'">
          <button class="secondary" @click="select('decline')">退回协办</button>
          <Btn class="primary" :why="canAssign(employee)" @click="select('accept')">接受并办理</Btn>
        </template>
        <template v-else-if="open && entry.status !== 'working' && !entry.child">
          <Btn
            class="secondary"
            :why="
              canAssign(employee) ||
              (pendingReceipt(output?.actions) ? '请先核对上一轮业务回执或远端取消状态，再开始下一轮' : '')
            "
            @click="running = true"
            >{{ entry.status === 'failed' ? '另开一轮' : '继续办理' }}</Btn
          >
          <button
            v-if="entry.status === 'review' || entry.status === 'human'"
            class="primary"
            @click="select('close')"
          >
            <CircleCheck />确认结案
          </button>
        </template>
        <Btn
          v-else-if="!open && !entry.parent"
          class="secondary"
          :why="stopped(employee)"
          @click="select('reopen')"
          >重开事项</Btn
        >
      </template>
    </template>
  </Modal>
  <ContinueCase
    v-if="running && entry"
    :employee="employee"
    :item="entry"
    @close="running = false"
    @done="complete"
  />
  <MemoryForm
    v-if="remembering && entry"
    :employee="employee"
    :draft="{
      lane: entry.lane,
      fromCase: entry.id,
      fromJob: output?.answer ? output.id : undefined,
      text: output?.suggestion || output?.answer?.slice(0, 500) || '',
    }"
    @done="complete"
    @close="remembering = false"
  />
</template>
<style scoped>
.work-detail {
  overflow-wrap: anywhere;
}
.work-detail h2 {
  margin: 14px 0 7px;
}
.task-content,
li p {
  white-space: pre-wrap;
  margin-top: 9px;
  line-height: 1.75;
}
.result,
.staff-action {
  padding: 16px;
  background: var(--muted);
  border-radius: 12px;
}
.result > * + * {
  display: block;
  margin-top: 10px;
}
.result :deep(.answer) {
  font-size: 14px;
}
.staff-action {
  border: 1px solid var(--line);
  background: #f9f9ff;
}
ol {
  list-style: none;
  padding: 0 0 0 6px;
  margin: 14px 0 0;
}
li {
  position: relative;
  padding: 0 0 19px 19px;
  border-left: 1px solid var(--line);
  font-size: 13px;
}
li::before {
  content: '';
  position: absolute;
  left: -5px;
  top: 5px;
  background: #bfc3d1;
  border: 2px solid white;
  border-radius: 50%;
  width: 9px;
  height: 9px;
}
li:first-child::before {
  background: var(--purple);
  box-shadow: 0 0 0 3px var(--lav);
}
li:last-child {
  border: none;
  padding-bottom: 1px;
}
li p {
  color: var(--text);
  margin-top: 5px;
}
</style>
