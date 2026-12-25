<script setup lang="ts">
import { computed } from 'vue'
import {
  Cable,
  Copy,
  Download,
  FileText,
  ThumbsUp,
  ThumbsDown,
  ChevronRight,
  Table2,
  Sheet,
  RefreshCw,
} from '@lucide/vue'
import { jobLabel, pendingJob, type WorkItem } from '@mira/domain/web'
import type { ResourceFile } from '@mira/contracts/files'
import { state, team } from '../../../../../composables/useSession'
import { dateTime } from '../../../../../utils/time'
import { act } from '../../../../../composables/useWorkspace'
import { confirmAction, close, attempt, toast, ui } from '../../../../../composables/useUi'
import { requestJobs } from '../../api'
import { tableData } from '../../../../../utils/files/download'
import { VerificationPanel } from '../../../../management/verification/ui'
import { PolicyDocEvidence } from '../../../../resources/knowledge/ui'
import { OperationResult } from '../../../../management/business/ui'
import { QualityFeedback } from '../../../../management/quality/ui'
import { JobSteps, JobStatus } from '../../../tasks/ui'
import RunProgress from '../RunProgress/index.vue'
import Answer from '../Answer/index.vue'
import Evidence from '../Evidence/index.vue'
import Avatar from '../../../../../components/Avatar/index.vue'
import { retryReason, retryLabel } from '../../../tasks/public'

const props = defineProps<{ j: WorkItem; controls: boolean; connection?: string; busy: boolean }>()
const emit = defineEmits<{
  inspect: [file: ResourceFile, saved: { id: string; index: number }]
  detail: [job: WorkItem]
  changed: []
  save: [item: WorkItem, format?: string]
  retry: [id: string]
}>()
const hasTable = computed(
  () => props.j.status === 'done' && !props.j.withheld && tableData(props.j.answer).length > 0,
)
const rating = (j: WorkItem) => {
  const r = state.value.runs.find((r) => r.id === j.runId)
  return r ? r.rating : j.rating
}
function closeWithReceipt() {
  const { id, team: workspace, updated: expectedRevision, operationResult: result } = props.j
  if (!result?.canClose || props.busy || ui.pending || props.j.withheld) return
  confirmAction(
    '确认按这张回执办结？',
    '回执号 ' +
      result.fields.receipt +
      '。任务将标记为已完成，保留原操作记录。不会再次提交业务操作或调用模型。',
    async () => {
      close()
      if (workspace !== team.value.id || id !== props.j.id || props.j.withheld) return
      const response = await attempt(() =>
        requestJobs({
          op: 'closeWithReceipt',
          team: workspace,
          id,
          expectedRevision,
          operationId: result.id,
        }),
      )
      if (workspace !== team.value.id || id !== props.j.id) return
      emit('changed')
      if (response) toast('已按业务回执办结')
    },
    '确认办结',
  )
}
async function rate(j: WorkItem, v: 'good' | 'bad') {
  if (await act({ op: 'rating', id: j.runId, rating: rating(j) === v ? '' : v }, '已保存评价'))
    emit('changed')
}
</script>
<template>
  <article class="exchange">
    <div class="question">{{ j.text }}</div>
    <div class="row wrap uploaded" v-if="j.files.length || j.operationName">
      <span v-if="j.operationName" class="pill"><Cable />{{ j.operationName }}</span>
      <button
        v-for="(f, index) in j.files"
        :key="index"
        class="pill"
        title="查看文字、下载或再次使用"
        @click="emit('inspect', f, { id: j.id, index })"
      >
        <FileText />{{ f.name }}
      </button>
    </div>
    <div class="row wrap message-head">
      <Avatar :icon="j.icon" :size="27" /><strong>{{ j.name }}</strong
      ><span class="hint">v{{ j.v }}</span>
      <span v-if="j.withheld" class="pill">{{ jobLabel[j.status] }}</span>
      <button v-else class="trace-link" @click="emit('detail', j)">
        <JobStatus :job="j" :connection="connection" /><ChevronRight :size="13" />
      </button>
    </div>
    <div class="respond">
      <JobSteps
        v-if="!j.withheld"
        :job="j"
        :controls="controls && !j.operationResult?.canClose"
        @changed="emit('changed')"
      />
      <RunProgress
        v-if="!j.withheld && j.status === 'running' && j.runningSince"
        :started="j.runningSince"
        :activity="j.activity"
        :fallback="j.history.at(-1)?.text"
      />
      <p v-if="j.answer && ['error', 'cancelled', 'paused'].includes(j.status)" class="hint">回答未完成</p>
      <OperationResult
        v-if="!j.withheld && j.operationResult"
        :result="j.operationResult"
        :busy="busy || !!ui.pending"
        @close-with-receipt="closeWithReceipt"
      />
      <Answer v-if="j.answer" :text="j.answer" />
      <div v-if="j.error && !j.operationResult?.canClose" class="info warn">{{ j.error }}</div>
      <p class="muted" v-else-if="j.status === 'scheduled'">
        计划在 {{ dateTime(j.due) }} 执行，可在任务中心调整。
      </p>
      <p class="muted" v-else-if="j.status === 'approval'">
        {{
          j.assignedReviewer
            ? '等待' + (team.members.find((m) => m.id === j.assignedReviewer)?.name || '指定审批人') + '审批'
            : '等待管理员分配审批人'
        }}{{ j.deadline ? ' · ' + dateTime(j.deadline) + ' 前处理' : '' }}。
      </p>
      <p
        class="muted"
        v-else-if="!j.answer && pendingJob(j.status) && !(j.status === 'running' && j.runningSince)"
      >
        {{ j.history.at(-1)?.text }}…
      </p>
      <div class="row wrap citations" v-if="j.sources.length">
        <span class="hint">参考</span><span class="pill" v-for="s in j.sources">{{ s }}</span>
      </div>
      <Evidence :items="j.evidence" />
      <Evidence :items="j.collaborators" peers />
      <VerificationPanel v-if="!j.withheld" :item="j" @changed="emit('changed')" />
      <PolicyDocEvidence
        v-if="j.status === 'done' && !j.withheld && j.policyVerification"
        :result="j.policyVerification"
      />
      <div
        class="row wrap result-tools"
        v-if="j.status === 'done' && !j.withheld && !j.receiptClosedAtRevision"
      >
        <QualityFeedback :run-id="j.runId" />
        <Btn class="ico" :why="j.answerDenied" tip="复制回答" @click="emit('save', j, 'copy')"><Copy /></Btn>
        <Btn class="ico" :why="j.answerDenied" tip="下载 Markdown" @click="emit('save', j)"><Download /></Btn>
        <Btn
          class="ico"
          v-if="hasTable"
          :why="j.answerDenied"
          tip="导出表格 CSV"
          @click="emit('save', j, 'csv')"
          ><Table2
        /></Btn>
        <Btn
          v-if="hasTable"
          class="ico"
          :why="j.answerDenied"
          tip="下载 Excel 表格"
          @click="emit('save', j, 'xlsx')"
          ><Sheet
        /></Btn>
        <Btn class="ico" tip="有帮助" :class="{ rated: rating(j) === 'good' }" @click="rate(j, 'good')"
          ><ThumbsUp
        /></Btn>
        <Btn class="ico" tip="没帮助" :class="{ rated: rating(j) === 'bad' }" @click="rate(j, 'bad')"
          ><ThumbsDown
        /></Btn>
        <span class="hint">{{ ((j.ms || 0) / 1000).toFixed(1) }} 秒 · {{ j.tokens }} Tokens</span>
      </div>

      <Btn
        class="text-btn"
        v-if="
          controls &&
          !j.withheld &&
          !j.operationResult?.canClose &&
          ['error', 'cancelled', 'rejected'].includes(j.status)
        "
        :why="busy ? '正在处理，请稍候' : retryReason(j)"
        @click="emit('retry', j.id)"
        ><RefreshCw />{{ retryLabel(j) }}</Btn
      >
    </div>
  </article>
</template>
<style scoped>
.question {
  max-width: 88%;
  margin-left: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  width: fit-content;
  background: #f0edff;
  border-radius: 16px 16px 3px 16px;
  padding: 12px 17px;
  line-height: 1.8;
  color: #342e53;
}
.uploaded button {
  white-space: normal;
  overflow-wrap: anywhere;
  max-width: 100%;
  min-width: 0;
}
.uploaded {
  justify-content: flex-end;
  margin-top: 6px;
}
.exchange + .exchange {
  margin-top: 28px;
}
.message-head {
  margin: 21px 0 10px;
  gap: 8px;
}
.trace-link {
  gap: 2px;
  color: var(--soft);
  margin-left: 4px;
}
.respond {
  padding-left: 35px;
}
.respond > .text-btn {
  margin-top: 12px;
}
.result-tools {
  gap: 4px;
  margin-top: 10px;
}
.result-tools .ico {
  width: 27px;
  height: 27px;
  color: var(--soft);
}
.result-tools svg {
  width: 15px;
}
.result-tools .rated {
  color: var(--purple);
}
.result-tools .hint {
  margin-left: 6px;
}
.citations {
  margin-top: 10px;
  gap: 5px;
}
.citations .pill {
  white-space: normal;
  overflow-wrap: anywhere;
}
@media (max-width: 680px) {
  .respond {
    padding-left: 0;
  }
}
</style>
