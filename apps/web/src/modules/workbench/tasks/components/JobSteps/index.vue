<script setup lang="ts">
import { computed, ref } from 'vue'
import { CircleCheck, LoaderCircle, Pause, Play, FileDown, Clock3, CircleAlert } from '@lucide/vue'
import { progressLabel, canResumeOperation, operationStates, nextStep } from '@mira/domain/business'
import { retryBlock, stageNames } from '@mira/domain/execution'
import type { ActionSummary } from '@mira/contracts/execution'
import type { ResourceFile } from '@mira/contracts/files'
import type { TurnStatus } from '@mira/contracts/jobs'
import { requestJobs } from '../../api'
import { attempt, toast, ui } from '../../../../../composables/useUi'
import { team } from '../../../../../composables/useSession'
import { dateTime } from '../../../../../utils/time'
import { go } from '../../../../../router/navigation'
import { approvalArgs } from '../../../../management/business/public'
import { download } from '../../../../../utils/files/download'
const props = defineProps<{
  job: {
    id: string
    actions?: ActionSummary[]
    artifacts?: ResourceFile[]
    artifactDenied?: string
    status: TurnStatus
    pauseReason?: string
    operation?: unknown
    canRetry?: boolean
  }
  controls?: boolean
  readOnly?: boolean
}>()
const emit = defineEmits<{ changed: [] }>()
const feedback = ref('')
const waiting = computed(() => props.job.actions?.find((s) => s.status === 'input'))
const locked = computed(() => (ui.pending ? '正在处理，请稍候' : ''))
const reason = computed(
  () =>
    locked.value ||
    retryBlock(props.job.actions) ||
    (props.job.operation && !canResumeOperation(props.job)
      ? '请等待已确认的操作完成，或停止后核对回执'
      : props.job.actions?.some(
            (a) =>
              a.status === 'uncertain' ||
              a.status === 'pending' ||
              (a.status === 'running' && (a.kind === 'operation' || a.remoteId)),
          )
        ? '请先核对外部操作或等待对方回执'
        : ''),
)
const reviewOnly = computed(
  () =>
    props.readOnly &&
    props.job.status === 'approval' &&
    props.job.actions?.every((a) => a.status === 'review'),
)
function label(s: ActionSummary) {
  if (s.status === 'review' || s.status === 'ready') return stageNames[s.status]
  if (s.status === 'running' && props.job.status !== 'running') {
    if (['error', 'rejected', 'cancelled'].includes(props.job.status)) return '已中止'
    return '等待续办'
  }
  return s.outcome ? operationStates[s.outcome] : stageNames[s.status]
}
const leaf = (s: ActionSummary) => props.job.actions?.find((a) => a.id === s.parent)?.label
async function update(op: string, task?: string) {
  if (op === 'cancelChild' && !confirm('停止这项协作？依赖此结果的步骤将无法继续。')) return
  await attempt(async () => {
    await requestJobs({ team: team.value.id, op, id: props.job.id, task, feedback: feedback.value.trim() })
    feedback.value = ''
    emit('changed')
    toast(
      op === 'verifyCancel'
        ? '已请求重新核对'
        : op === 'cancelChild'
          ? '已请求停止子任务'
          : op === 'pause'
            ? '已暂停任务'
            : '已提交续办',
    )
  })
}
function exportFile(index: number) {
  return attempt(async () => {
    const file = await requestJobs<ResourceFile>({
      op: 'artifact',
      team: team.value.id,
      id: props.job.id,
      index,
    })
    download(file.name, file.text)
  })
}
</script>
<template>
  <section
    class="job-steps"
    v-if="job.actions?.length || (controls && (job.canRetry || ['running', 'paused'].includes(job.status)))"
  >
    <div class="row wrap head">
      <strong>{{ reviewOnly ? '待确认内容' : progressLabel(job) || '办理进度' }}</strong><small
        v-if="!reviewOnly && job.actions?.length"
        >已完成 {{ job.actions.filter((a) => a.status === 'done').length }} / {{ job.actions.length }}</small
      >
      <Btn
        v-if="controls && job.status === 'running'"
        class="push text-btn"
        :why="reason"
        @click="update('pause')"
        ><Pause :size="14" />暂停</Btn
      >
    </div>
    <p v-if="!reviewOnly && nextStep(job)" class="hint">{{ nextStep(job) }}</p>
    <ol v-if="job.actions?.length">
      <li v-for="s in job.actions" :key="s.id" :class="[s.status, { nested: s.parent }]">
        <div class="dot">
          <CircleCheck v-if="s.status === 'done'" /><LoaderCircle
            v-else-if="s.status === 'running' && job.status === 'running'"
            class="spin"
          /><Clock3 v-else-if="['review', 'input', 'running', 'ready'].includes(s.status)" /><CircleAlert
            v-else
          />
        </div>
        <div class="grow">
          <div class="row wrap step-head">
            <span>{{ s.label }}</span><small>{{ label(s) }}</small>
            <Btn
              v-if="
                controls &&
                s.kind === 'agent' &&
                ((s.status === 'running' && job.status === 'running') ||
                  (['input', 'running'].includes(s.status) && job.status === 'paused'))
              "
              class="text-btn danger-text push"
              :why="locked"
              @click="update('cancelChild', s.id)"
              >停止协作</Btn
            >
          </div>
          <p v-if="s.detail">{{ s.detail }}</p>
          <button
            v-if="s.kind === 'operation' && (s.status === 'uncertain' || s.outcome === 'accepted')"
            class="text-btn"
            @click="go('business/receipts/' + s.id)"
          >
            按原编号核对回执
          </button>
          <Btn
            v-if="
              s.status === 'pending' && s.remoteId && !['running', 'queued'].includes(job.status) && !readOnly
            "
            class="text-btn"
            :why="locked"
            @click="update('verifyCancel', s.id)"
            >重新核对取消状态</Btn
          >
          <p v-if="s.kind === 'review' && s.arguments" class="opinion">{{ s.arguments['协作意见'] }}</p>
          <pre v-else-if="s.arguments">{{
            reviewOnly && s.kind === 'operation'
              ? approvalArgs(s.arguments)
              : JSON.stringify(s.arguments, null, 2)
          }}</pre>
          <p v-if="s.basis?.length">依据 {{ s.basis.join('，') }}</p>
          <details v-if="!reviewOnly && (s.kind === 'agent' || s.kind === 'operation' || s.parent)">
            <summary>
              {{ s.kind === 'agent' ? '子任务' : '步骤' }} · {{ s.id.slice(-8)
              }}{{ s.remoteStatus ? ' · ' + s.remoteStatus : '' }}
            </summary>
            <div>编号 {{ s.id }} · {{ dateTime(s.at) }}</div>
            <div v-if="s.parent">上级 {{ leaf(s) }} · {{ s.parent }}</div>
            <div v-if="s.runId">运行 {{ s.runId }}</div>
            <div v-if="s.remoteId">远端 {{ s.remoteId }}</div>
          </details>
        </div>
      </li>
    </ol>
    <div class="row wrap" v-if="job.artifacts?.length">
      <Btn
        class="secondary sm"
        v-for="(a, index) in job.artifacts"
        :key="index"
        :why="job.artifactDenied || locked"
        @click="exportFile(index)"
        ><FileDown />{{ a.name }}</Btn
      >
    </div>
    <div v-if="controls && job.canRetry && job.status === 'error'">
      <Btn class="primary sm" :why="reason" @click="update('retry')"><Play />从原任务续办</Btn>
    </div>
    <div class="stack small" v-if="controls && job.status === 'paused'">
      <label class="field" v-if="waiting?.kind !== 'agent' && !job.operation && job.pauseReason !== 'login'">
        <span>{{ waiting ? '补充所需信息' : '补充说明（选填）' }}</span>
        <textarea rows="2" v-model="feedback" maxlength="1600" placeholder="只补充本次办理所需的信息" />
      </label>
      <div>
        <Btn
          class="primary sm"
          :why="reason || (waiting?.kind === 'input' && !feedback.trim() ? '请填写补充信息后继续' : '')"
          @click="update('resume')"
          ><Play />{{ waiting?.kind === 'agent' && waiting.remoteId ? '继续查询原任务' : '继续办理' }}</Btn
        >
      </div>
    </div>
  </section>
</template>
<style scoped>
.job-steps {
  --rail: #dfe2ee;
  background: #fafbfe;
  border: 1px solid var(--line);
  padding: 13px 16px;
  border-radius: 12px;
  font-size: 13px;
  display: grid;
  gap: 12px;
  margin: 10px 0 14px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.head strong {
  font-size: 13px;
}
ol {
  margin: 0;
  padding: 0;
  list-style: none;
}
li {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  line-height: 1.55;
  padding: 0 0 15px;
}
li:last-child {
  padding-bottom: 0;
}
li:not(:last-child):before {
  content: '';
  position: absolute;
  top: 18px;
  left: 8px;
  bottom: 0;
  border-left: 1px solid var(--rail);
}
li.nested {
  padding-left: 24px;
}
.dot {
  color: #ae6a14;
  display: flex;
  margin-top: 2px;
}
.dot svg {
  width: 17px;
  height: 17px;
}
.done .dot {
  color: var(--green);
}
.running .dot,
.ready .dot {
  color: var(--purple);
}
.step-head {
  gap: 8px;
}
.step-head span {
  font-weight: 550;
}
details,
p,
small {
  font-size: 12px;
  color: var(--soft);
}
summary {
  cursor: pointer;
}
details,
p {
  margin-top: 4px;
}
.opinion,
pre {
  max-height: 220px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 10px;
  border: 1px solid var(--line);
  background: white;
  border-radius: 8px;
  margin: 9px 0;
}
</style>
