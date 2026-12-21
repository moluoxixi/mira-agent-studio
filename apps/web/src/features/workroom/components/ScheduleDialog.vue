<script setup lang="ts">
import { ref } from 'vue'
import { CheckCircle2 } from '@lucide/vue'
import { dateInput } from '../../../app/web'
import Modal from '../../../shared/ui/Modal.vue'
import { now } from '../../../app/studio'
import { scheduleReason } from '../../tasks/public'

const props = defineProps<{ time: string; approval: boolean; reason: string; requiredApproval: boolean }>()
const emit = defineEmits<{ cancel: []; save: [time: string, approval: boolean, reason: string] }>()
const workingTime = ref(props.time),
  workingApproval = ref(props.approval),
  workingReason = ref(props.reason)
function savePlan() {
  if (scheduleReason(workingTime.value, Date.now(), true)) return
  emit(
    'save',
    workingTime.value,
    workingApproval.value,
    props.requiredApproval || workingApproval.value ? workingReason.value : '',
  )
}
</script>
<template>
  <Modal title="运行安排" :exit="() => emit('cancel')">
    <div class="stack">
      <label class="field"
        ><span>执行时间</span
        ><input type="datetime-local" :min="dateInput(Date.now() + 60000)" v-model="workingTime"
      /></label>
      <div class="row">
        <span class="hint grow"
          >留空立即执行。定时任务只在服务运行时执行，离线期间到期的任务会在启动后补跑。</span
        ><button v-if="workingTime" class="text-btn" @click="workingTime = ''">清空时间</button>
      </div>
      <p v-if="requiredApproval" class="info">团队规定此任务需由另一位发布人或管理员批准。</p>
      <label v-else class="web-check"
        ><input type="checkbox" v-model="workingApproval" />执行前请发布人或管理员审批</label
      >
      <label v-if="requiredApproval || workingApproval" class="field"
        ><span>申请说明</span
        ><textarea
          rows="3"
          maxlength="240"
          v-model="workingReason"
          placeholder="向审批人说明任务用途（选填）"
        /><span class="hint"
          >审批人可查看说明、Agent 和待办操作的具体参数。问题全文和附件不会自动转交。</span
        ></label
      >
    </div>
    <template #footer
      ><button class="secondary" @click="emit('cancel')">取消</button>
      <Btn class="primary" :why="scheduleReason(workingTime, now, true)" @click="savePlan"
        ><CheckCircle2 />确定</Btn
      >
    </template></Modal
  >
</template>
