<script setup lang="ts">
import { ref, watch } from 'vue'
import { ChevronRight, Clock3 } from '@lucide/vue'
import { nextStep } from '@mira/domain/business'
import type { WorkSummary } from '@mira/domain/web'
import { dateTime, now } from '../../../../../utils/time'
import Avatar from '../../../../../components/Avatar/index.vue'
import JobStatus from '../JobStatus/index.vue'
import { taskGroup } from '../../presentation'

const props = defineProps<{ items: WorkSummary[]; review: boolean; filterKey: string }>()
const emit = defineEmits<{ open: [job: WorkSummary] }>()
const pageSize = 30
const limit = ref(pageSize)
// Retain the visible page across background refreshes, even if a task changes state.
watch(
  () => props.filterKey,
  () => {
    limit.value = pageSize
  },
)
function hint(job: WorkSummary) {
  if (job.withheld) return '资料访问权限已变化，相关内容已隐藏。'
  if (props.review) return job.reason || job.operationName || '请核对运行申请。'
  if (taskGroup(job) !== '待处理') return ''
  if (job.status === 'approval' && !job.assignedReviewer) return '等待管理员分配审批人。'
  return nextStep(job) || job.error || ''
}
function planned(job: WorkSummary) {
  return job.due > job.created && ['approval', 'scheduled'].includes(job.status)
}
</script>
<template>
  <div class="tasks">
    <button v-for="j in items.slice(0, limit)" :key="j.id" class="task" @click="emit('open', j)">
      <Avatar :icon="j.icon" :size="38" />
      <span class="subject">
        <strong>{{ j.title }}</strong>
        <span class="meta"
          >{{ j.name }} · v{{ j.v }} · {{ j.by }} ·
          {{ j.via === 'a2a' ? 'A2A' : j.via === 'staff' ? '数字员工' : 'Web'
          }}<template v-if="j.attempt > 1"> · 第 {{ j.attempt }} 次</template></span
        >
      </span>
      <span class="task-state"><JobStatus :job="j" /></span>
      <span
        class="task-date"
        v-if="review && j.deadline"
        :class="{ 'danger-text': j.deadline - now < 3600000 }"
        ><Clock3 />审批截止 {{ dateTime(j.deadline) }}</span
      >
      <span v-else class="task-date"
        ><Clock3 v-if="planned(j)" />{{ planned(j) ? '计划执行' : '更新于' }}
        {{ dateTime(planned(j) ? j.due : j.updated) }}</span
      >
      <span class="open">{{ review ? '处理' : '详情' }}<ChevronRight /></span>
      <span v-if="hint(j)" class="advice">{{ hint(j) }}</span>
    </button>
    <button class="more" v-if="items.length > limit" @click="limit += pageSize">
      再显示 {{ Math.min(items.length - limit, pageSize) }} 项 · 还有 {{ items.length - limit }} 项
    </button>
  </div>
</template>
<style scoped>
.tasks {
  border: 1px solid var(--line);
  border-radius: 14px;
  overflow: hidden;
  min-width: 0;
}
.task {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) minmax(90px, auto) minmax(160px, auto) auto;
  gap: 6px 16px;
  align-items: center;
  text-align: left;
  width: 100%;
  padding: 16px 18px;
  white-space: normal;
  border-radius: 0;
  font-weight: 400;
}
.task + .task,
.more {
  border-top: 1px solid var(--line);
}
.task:hover,
.task:focus-visible,
.more:hover {
  background: #f8f8fe;
}
.task:focus-visible,
.more:focus-visible {
  outline-offset: -3px;
}
.subject {
  display: grid;
  min-width: 0;
  gap: 5px;
}
.subject strong,
.advice {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.subject strong {
  font-size: 14px;
  color: var(--ink);
}
.meta,
.task-date,
.advice {
  color: var(--text);
  font-size: 12px;
}
.meta {
  overflow-wrap: anywhere;
}
.task-state {
  justify-self: start;
  max-width: 170px;
}
.task-state :deep(.pill) {
  white-space: normal;
}
.task-date,
.open {
  display: flex;
  align-items: center;
  gap: 4px;
  font-variant-numeric: tabular-nums;
}
.task-date svg {
  width: 14px;
  height: 14px;
}
.open,
.more {
  font-size: 13px;
  color: var(--purple);
}
.advice {
  grid-column: 2/-1;
  border-left: 2px solid #b9aafa;
  padding-left: 9px;
}
.more {
  width: 100%;
  padding: 14px;
}
@media (max-width: 960px) {
  .task {
    grid-template-columns: auto minmax(0, 1fr) auto;
    gap: 8px 11px;
  }
  .task-date {
    grid-column: 2;
  }
  .open {
    justify-self: end;
  }
  .task-state {
    justify-self: end;
    max-width: 120px;
  }
  .advice {
    grid-column: 2/-1;
  }
}
@media (max-width: 560px) {
  .task {
    padding: 14px 12px;
    gap: 10px 8px;
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .task > :first-child {
    display: none;
  }
  .task-date {
    grid-column: 1;
  }
  .advice {
    grid-column: 1/-1;
  }
  .task-state {
    max-width: 92px;
  }
  .open {
    font-size: 12px;
  }
}
</style>
