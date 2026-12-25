<script setup lang="ts">
import { ArrowLeft, ArrowUpRight } from '@lucide/vue'
import { pendingJob } from '@mira/domain/web'
import { team } from '../../../../../composables/useSession'
import { dateTime, now, dateInput } from '../../../../../utils/time'
import { openChat } from '../../../../../router/navigation'
import Avatar from '../../../../../components/Avatar/index.vue'
import JobStatus from '../JobStatus/index.vue'
import JobSteps from '../JobSteps/index.vue'
import JobTimeline from '../JobTimeline/index.vue'
import Modal from '../../../../../components/Modal/index.vue'
import { retryLabel, scheduleReason } from '../../presentation'
import type { useTaskDetail } from '../../composables/useTaskDetail'

const props = defineProps<{ detail: ReturnType<typeof useTaskDetail>; conversationTitle: string }>()
const {
  closeDetail,
  picked,
  selected,
  canDecide,
  canReschedule,
  retryWhy,
  mode,
  reason,
  date,
  shown,
  inspecting,
  proposed,
  selfWhy,
  isBusy,
  action,
  update,
  connection,
  eventHead,
} = props.detail
</script>
<template>
  <Modal v-if="picked" :title="canDecide ? '审批申请' : '任务详情'" :width="560" :exit="closeDetail">
    <div class="stack">
      <div class="task-identity">
        <Avatar :icon="picked.icon" :size="42" />
        <div>
          <h3>{{ picked.name }}</h3>
          <small>v{{ picked.v }} · {{ picked.by }}</small>
        </div>
        <div class="row wrap task-state">
          <JobStatus :job="picked" :connection="!canDecide ? connection : undefined" />
        </div>
      </div>
      <strong class="detail-title">{{ picked.title }}</strong>
      <div class="summary-table">
        <div>
          <span>任务编号</span><code>{{ picked.id }}</code>
        </div>
        <div v-if="conversationTitle && conversationTitle !== picked.title">
          <span>所属对话</span>{{ conversationTitle }}
        </div>
        <div v-if="picked.requestedBy">
          <span>交办人</span
          >{{ team.members.find((m) => m.id === picked?.requestedBy)?.name || '成员已离开团队' }}
        </div>
        <div><span>提交时间</span>{{ dateTime(picked.created) }}</div>
        <div><span>计划执行</span>{{ picked.due > picked.created ? dateTime(picked.due) : '尽快执行' }}</div>
        <div v-if="picked.status === 'approval'">
          <span>当前审批人</span
          >{{
            team.members.find((m) => m.id === picked?.assignedReviewer)?.name ||
            (picked.assignedReviewer ? '已指派 · ' + picked.assignedReviewer.slice(-6) : '待管理员分配')
          }}<small v-if="picked.deadline"> · {{ dateTime(picked.deadline) }} 到期</small>
        </div>
        <div v-if="picked.replaces"><span>补救原单</span>{{ picked.replaces }}</div>
        <div v-if="picked.operationName"><span>MCP 操作</span>{{ picked.operationName }}</div>
        <div v-if="picked.reason"><span>申请说明</span>{{ picked.reason }}</div>
      </div>
      <JobTimeline v-if="selected && !selected.withheld && !canDecide" :job="selected" :head="eventHead" />
      <p class="hint" v-if="inspecting">{{ inspecting }}</p>
      <JobSteps v-else-if="shown" :job="shown" read-only />
      <p v-if="proposed" class="hint">
        {{ proposed.kind === 'review' ? '请核对协作意见。' : '本次仅批准以上参数。' }}申请编号
        {{ proposed.id }} · 校验码 {{ proposed.proof?.slice(0, 12) }}
      </p>
      <p class="info warn" v-if="picked.error">{{ picked.error }}</p>
      <p class="info" v-if="canDecide">
        {{
          picked.via === 'staff'
            ? '数字员工按提交时的岗位或个人授权执行，审批不会增加权限。'
            : '批准后以申请人的身份执行。'
        }}{{
          proposed?.kind === 'review'
            ? '驳回后将停止后续步骤。'
            : proposed
              ? '更改参数需重新申请。'
              : '请核对申请说明和业务用途后批准。'
        }}
      </p>
      <label class="field" v-if="mode === 'reject'"
        ><span>驳回原因</span><textarea v-model="reason" rows="3" maxlength="240" />
      </label>
      <label class="field" v-else-if="mode === 'time' && canReschedule"
        ><span>新的执行时间</span
        ><input type="datetime-local" v-model="date" :min="dateInput(Date.now() + 60000)"
      /></label>
      <div class="row wrap" v-else-if="selected">
        <Btn
          v-for="step in selected.actions?.filter((s) => s.status === 'pending' && s.remoteId)"
          :key="step.id"
          class="secondary sm"
          :why="isBusy"
          @click="action({ op: 'verifyCancel', id: selected.id, task: step.id }, '已请求核对远端状态')"
          >核对取消状态 · {{ step.label }}</Btn
        >
        <button class="secondary sm" @click="openChat(selected.agent, selected.session)">
          查看对话与进度<ArrowUpRight />
        </button>
        <button class="secondary sm" v-if="canReschedule" @click="mode = 'time'">调整时间</button>
        <Btn
          class="text-btn danger-text"
          v-if="pendingJob(selected.status) || selected.status === 'paused'"
          :why="isBusy"
          @click="update('cancel')"
          >取消任务</Btn
        >
        <Btn
          v-if="
            ['error', 'cancelled', 'rejected', 'paused'].includes(selected.status) &&
            !selected.actions?.some((s) => s.status === 'input' && s.kind !== 'agent')
          "
          class="secondary sm"
          :why="isBusy || retryWhy"
          @click="update(selected.status === 'paused' ? 'resume' : 'retry')"
          >{{ retryLabel(selected) }}</Btn
        >
      </div>
    </div>
    <template #footer>
      <button v-if="mode !== 'detail'" class="secondary" @click="mode = 'detail'"><ArrowLeft />返回</button
      ><button v-else class="secondary" @click="closeDetail">关闭</button>
      <Btn
        class="primary"
        v-if="mode === 'reject'"
        :why="inspecting || isBusy || (!reason.trim() ? '请填写驳回原因' : '')"
        @click="update('reject')"
        >确认驳回</Btn
      >
      <Btn
        class="primary"
        v-else-if="mode === 'time' && canReschedule"
        :why="isBusy || scheduleReason(date, now)"
        @click="update('reschedule')"
        >保存时间</Btn
      >
      <template v-else-if="canDecide"
        ><Btn
          class="secondary danger-text"
          :why="inspecting || (proposed && selfWhy) || isBusy"
          @click="mode = 'reject'"
          >驳回</Btn
        ><Btn class="primary" :why="inspecting || isBusy || selfWhy" @click="update('approve')">{{
          proposed?.kind === 'review' ? '批准继续' : '批准运行'
        }}</Btn></template
      >
    </template>
  </Modal>
</template>
<style scoped>
.task-identity {
  display: grid;
  align-items: center;
  grid-template-columns: 42px minmax(0, 1fr) auto;
  gap: 6px 10px;
  overflow-wrap: anywhere;
}
@media (max-width: 480px) {
  .task-identity {
    grid-template-columns: 42px minmax(0, 1fr);
  }
  .task-state {
    grid-column: 2;
  }
}
.detail-title {
  overflow-wrap: anywhere;
  font-size: 16px;
}
</style>
