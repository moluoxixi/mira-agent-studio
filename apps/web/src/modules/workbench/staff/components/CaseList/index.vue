<script setup lang="ts">
import { computed } from 'vue'
import { Search, ChevronRight, ArrowRight, BookOpenCheck, FolderClock, AlarmClock } from '@lucide/vue'
import { finalCase, type CaseSummary, type EmployeeView, caseGroup, needsAttention } from '@mira/domain/staff'
import { dateTime } from '../../../../../utils/time'
import { canAssign, caseStatus } from '../../presentation'
const props = defineProps<{ employee: EmployeeView; items: CaseSummary[]; filter: string; keyword: string }>()
const emit = defineEmits<{
  'update:keyword': [value: string]
  'update:filter': [value: string]
  open: [key: string]
  deliver: [key: string]
  assign: []
  clear: []
}>()
const groups = ['全部', '待处理', '办理中', '已结束']
const search = computed({
  get: () => props.keyword,
  set: (value: string) => emit('update:keyword', value),
})
const filtered = computed(() => {
  const term = props.keyword.trim().toLowerCase()
  return props.items.filter(
    (c) =>
      (props.filter === '全部' || caseGroup(c) === props.filter) &&
      (c.title + ' ' + c.id).toLowerCase().includes(term),
  )
})
</script>
<template>
  <div class="row wrap case-controls">
    <div class="case-filters">
      <button v-for="g in groups" :key="g" :aria-pressed="filter === g" @click="emit('update:filter', g)">
        {{ g }}
      </button>
    </div>
    <label class="search push"
      ><Search /><input v-model="search" aria-label="搜索事项" placeholder="搜索事项"
    /></label>
  </div>
  <div v-if="filtered.length">
    <div v-for="c in filtered" :key="c.id" class="employee-row">
      <button class="case-row" @click="emit('open', c.id)">
        <span class="case-glyph" :class="{ hot: needsAttention(c), done: c.status === 'closed' }"
          ><AlarmClock v-if="c.escalated && !finalCase(c.status)" /><BookOpenCheck
            v-else-if="c.status === 'closed'" /><FolderClock v-else
        /></span>
        <span class="grow ellipsis">
          <strong class="ellipsis">{{ c.title }}</strong>
          <small class="ellipsis"
            >{{
              c.trial
                ? '试岗'
                : c.lane === 'personal'
                  ? '个人委托'
                  : c.from
                    ? '协办 · ' + c.from
                    : c.plan
                      ? '计划任务'
                      : '岗位工作'
            }}
            ·
            {{
              finalCase(c.status)
                ? '结束 ' + dateTime(c.ended!)
                : c.remindAt
                  ? '提醒 ' + dateTime(c.remindAt)
                  : '截止 ' + dateTime(c.deadline)
            }}</small
          >
        </span>
        <span class="row case-state" :class="{ urgent: needsAttention(c) }"
          >{{ c.escalated && !finalCase(c.status) ? '已超时 · ' : ''
          }}{{ c.confirmation ? '试岗已确认' : caseStatus(c) }}</span
        ><ChevronRight :size="15" />
      </button>
      <button
        v-if="
          !c.trial &&
          c.lane === 'post' &&
          employee.manage &&
          employee.status === 'active' &&
          !['working', 'cancelled', 'offered'].includes(c.status)
        "
        class="text-btn delivery-link"
        @click="emit('deliver', c.id)"
      >
        {{ c.recipients?.length ? '交付范围 · ' + c.recipients.length : '设置交付' }}
      </button>
    </div>
  </div>
  <div class="staff-blank" v-else>
    <FolderClock />
    <h3>{{ items.length ? '没有匹配的事项' : '还没有工作事项' }}</h3>
    <p>
      {{ items.length ? '可以切换筛选条件或清空搜索。' : '交办一项具体工作，执行结果会在这里等你核验。' }}
    </p>
    <button v-if="items.length" class="text-btn" @click="emit('clear')">清除筛选</button>
    <button v-else-if="!canAssign(employee)" class="text-btn" @click="emit('assign')">
      交办第一项任务<ArrowRight />
    </button>
  </div>
</template>
<style scoped>
.employee-row {
  display: flex;
  align-items: center;
  gap: 14px;
  border-bottom: 1px solid var(--line);
}
.employee-row:last-child,
.employee-row .case-row {
  border: 0;
}
.employee-row .case-row {
  min-width: 0;
  flex: 1;
}
.employee-row .delivery-link {
  font-size: 12px;
}
@media (max-width: 620px) {
  .employee-row {
    align-items: stretch;
    flex-direction: column;
    gap: 0;
  }
  .employee-row .delivery-link {
    align-self: flex-end;
    margin: -6px 0 12px;
  }
}
</style>
