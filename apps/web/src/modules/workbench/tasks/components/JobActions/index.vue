<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronRight, RotateCcw, X } from '@lucide/vue'
import type { JobDetail } from '@mira/contracts/jobs/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { ui } from '../../../../../composables/useUi'
import { go } from '../../../../../router/navigation'
import { can, requestId } from '../../../../../utils/request/platform'
import { jobCommand, type JobAction } from '../../client'
import JobMaterials from '../JobMaterials/index.vue'
import IntakeReview from '../IntakeReview/index.vue'
import { activeJob, cancelableRead } from '../../status'

const props = defineProps<{ job: JobDetail }>()
const emit = defineEmits<{ changed: [] }>()
const text = ref('')
const { busy, error, run } = useOperation()
const canCancel = computed(
  () =>
    can('jobs.cancel') &&
    (cancelableRead(props.job) ||
      (activeJob(props.job.state) && !props.job.purchaseStep) ||
      props.job.state === 'scheduled' ||
      props.job.state === 'needs_input' ||
      (props.job.state === 'waiting' && !props.job.callId)),
)
const stage = { purchase: '采购', reserve: '预留', ship: '发货' }
const attached = computed(() => !!props.job.files?.length)
let key = '',
  last = ''
watch(text, () => {
  ui.dirty = !!text.value
})

function act(op: JobAction, receiptOnly?: boolean) {
  if (busy.value || (op === 'cancel' && !canCancel.value)) return
  if (op === 'cancel' && !window.confirm('确认取消这项任务？已发生的费用仍会记录。')) return
  if (op === 'supply' && !text.value.trim()) return
  const extra = op === 'supply' ? { text: text.value.trim() } : op === 'resume' ? { receiptOnly } : {}
  const signature = JSON.stringify([props.job.jobId, props.job.revision, op, extra])
  if (signature !== last) {
    key = requestId()
    last = signature
  }
  return run(async () => {
    await jobCommand(props.job, op, key, extra)
    text.value = ''
    ui.dirty = false
    emit('changed')
  })
}
</script>

<template>
  <IntakeReview
    v-if="job.channel === 'intake'"
    :key="job.jobId + '-' + job.revision"
    :job="job"
    @changed="emit('changed')"
  />
  <JobMaterials v-else :key="job.jobId + '-' + job.revision" :job="job" />
  <div v-if="job.state !== 'succeeded' || job.tool" class="p-stack">
    <p v-if="job.state === 'scheduled' && job.due" class="p-muted">
      预约于 {{ new Date(job.due).toLocaleString('zh-CN', { hour12: false }) }} 开始。到时会重新核对权限。
    </p>
    <p v-if="job.purchaseStep" class="p-muted">
      当前步骤 · {{ stage[job.purchaseStep]
      }}<template v-if="job.retryable"
        >。企业已确认本步未受理，重试后需按原单再次确认，已办步骤保持不变。</template
      >
    </p>
    <label v-if="job.state === 'needs_input' && can('jobs.supply')" class="p-field">
      补充资料
      <textarea v-model="text" maxlength="32000" rows="3" placeholder="补全本轮要用的信息" />
    </label>
    <p v-if="job.state === 'receipt'" class="p-muted">
      {{
        job.reviewPending
          ? '原单已回执。请按原委托继续复核与汇总，已有结论会保留。'
          : attached
            ? '已收到原单回执。请继续分析附件后办结。'
            : '原单已回执。直接办结不再运行助手，继续分析会产生新的用量。'
      }}
    </p>
    <p v-else-if="job.state === 'unknown'" class="p-muted">
      尚未确认企业处理结果。请先核对原单，避免重复提交。
    </p>
    <p v-else-if="job.state === 'failed' && !job.retryable" class="p-muted">
      这次执行不可重试，请在任务详情中核对办理记录。
    </p>
    <div class="p-row">
      <Btn
        v-if="job.tool && (job.callId || job.state === 'waiting') && can('enterprise.receipt')"
        class="secondary"
        @click="go('business/' + job.jobId)"
        >{{
          job.callId
            ? '查看业务办理'
            : job.purchaseStep && job.purchaseStep !== 'purchase'
              ? '核对本步信息'
              : '填写业务信息'
        }}<ChevronRight
      /></Btn>
      <Btn
        v-if="job.state === 'needs_input' && can('jobs.supply')"
        class="primary"
        :why="busy ? '正在提交，请稍候' : !text.trim() && '输入补充资料后可继续'"
        @click="act('supply')"
        >补充并继续</Btn
      >
      <template v-if="job.state === 'receipt' && can('jobs.resume')">
        <Btn
          v-if="!job.reviewPending && !attached"
          class="primary"
          :why="busy && '正在办结，请稍候'"
          @click="act('resume', true)"
          >直接办结</Btn
        >
        <Btn class="secondary" :why="busy && '正在办结，请稍候'" @click="act('resume', false)">{{
          job.reviewPending ? '继续复核与汇总' : '请助手分析'
        }}</Btn>
      </template>
      <Btn
        v-if="job.state === 'failed' && job.retryable && can('jobs.retry')"
        class="secondary"
        :why="busy && '正在提交，请稍候'"
        @click="act('retry')"
        ><RotateCcw />{{ job.purchaseStep ? '按原单重新确认' : '重试执行' }}</Btn
      >
      <Btn v-if="canCancel" class="secondary" :why="busy && '正在更新，请稍候'" @click="act('cancel')"
        ><X />取消任务</Btn
      >
    </div>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
  </div>
</template>
