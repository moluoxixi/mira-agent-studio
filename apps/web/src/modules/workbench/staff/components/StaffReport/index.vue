<script setup lang="ts">
import { ref, computed } from 'vue'
import { Download, ChevronRight } from '@lucide/vue'
import { type CaseSummary, type EmployeeView, caseLabels, finalCase } from '@mira/domain/staff'
import { dateTime } from '../../../../../utils/time'
import { csv } from '../../../../../utils/files/download'
const props = defineProps<{ employee: EmployeeView; items: CaseSummary[] }>()
const emit = defineEmits<{ open: [id: string] }>()
const period = ref('全部'),
  lane = ref(props.employee.manage ? 'post' : 'personal')
const results = computed(() => {
  const since = new Date()
  since.setHours(0, 0, 0, 0)
  const days = period.value === '今天' ? 1 : period.value === '近 7 天' ? 7 : 30
  since.setDate(since.getDate() - days + 1)
  return props.items.filter(
    (c) => c.lane === lane.value && (period.value === '全部' || c.created >= since.getTime()),
  )
})
const counts = computed(() => {
  const done = results.value.filter((x) => x.status === 'closed')
  const onTime = done.filter((x) => x.ended && x.ended <= x.deadline)
  const touched = results.value.filter((x) => x.status !== 'cancelled')
  const overdue = touched.filter((x) => x.status !== 'closed' && x.deadline <= Date.now())
  return {
    done: done.length,
    onTime: onTime.length,
    active: touched.length - done.length,
    overdue,
    cancelled: results.value.length - touched.length,
  }
})
function exportReport() {
  csv(props.employee.name + '-' + (lane.value === 'post' ? '岗位工作' : '我的委托') + '-' + period.value, [
    ['工号', '姓名', '事项', '状态', '创建时间', '截止时间', '结束时间', '超时提醒时间', '事项编号'],
    ...results.value.map((c) => [
      props.employee.code,
      props.employee.name,
      c.title,
      caseLabels[c.status],
      dateTime(c.created),
      dateTime(c.deadline),
      c.ended ? dateTime(c.ended) : '',
      c.escalated ? dateTime(c.escalated) : '',
      c.id,
    ]),
  ])
}
</script>
<template>
  <div class="stack report">
    <div class="row wrap">
      <select aria-label="报告范围" v-model="lane" v-if="employee.manage">
        <option value="post">岗位工作</option>
        <option value="personal">我的委托</option>
      </select>
      <select aria-label="报告周期" v-model="period">
        <option>今天</option>
        <option>近 7 天</option>
        <option>近 30 天</option>
        <option>全部</option>
      </select>
      <Btn
        class="secondary push"
        :why="!results.length ? '当前范围没有记录，请切换周期或先交办事项' : ''"
        @click="exportReport"
        ><Download />导出明细</Btn
      >
    </div>
    <div class="report-sheet">
      <small>按创建时间统计 · 共 {{ results.length }} 项</small>
      <h3>{{ employee.name }}的{{ lane === 'post' ? '岗位工作' : '个人委托' }}报告</h3>
      <div class="track" aria-hidden="true">
        <div :style="{ flex: counts.done }" />
        <div :style="{ flex: counts.active }" />
        <div :style="{ flex: counts.cancelled }" />
      </div>
      <div class="row wrap legend">
        <span>已结案 {{ counts.done }}</span
        ><span>办理中 {{ counts.active }}</span
        ><span>已取消 {{ counts.cancelled }}</span>
      </div>
      <p v-if="counts.done">
        已结案的事项中，{{ counts.onTime }} 项按时完成，{{ counts.done - counts.onTime }} 项超过截止时间。
      </p>
      <p v-else>还没有确认结案的事项，模型生成结果不计入结案。</p>
      <p v-if="counts.overdue.length" class="danger-text">
        当前 {{ counts.overdue.length }} 项已超期，仍需跟进。
      </p>
    </div>
    <section>
      <h3>需要跟进</h3>
      <p class="hint" v-if="!counts.active">所选周期内暂无未结束的事项。</p>
      <button
        class="outstanding"
        v-for="c in results.filter((c) => !finalCase(c.status)).sort((a, b) => a.deadline - b.deadline)"
        :key="c.id"
        @click="emit('open', c.id)"
      >
        <span class="ellipsis">{{ c.title }}</span>
        <small class="push">{{ caseLabels[c.status] }}</small><ChevronRight :size="16" />
      </button>
    </section>
  </div>
</template>
<style scoped>
.report-sheet {
  background: #f8f9fc;
  border-radius: 14px;
  padding: 23px;
}
.report-sheet h3 {
  font-size: 20px;
  margin: 6px 0 20px;
}
.track {
  height: 11px;
  border-radius: 5px;
  overflow: hidden;
  background: var(--line);
  display: flex;
  gap: 2px;
}
.legend {
  gap: 18px;
  font-size: 13px;
  color: var(--text);
  margin: 14px 0 16px;
}
.legend span:before {
  content: '';
  display: inline-block;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  margin-right: 6px;
}
.track div:first-child,
.legend span:first-child:before {
  background: var(--green);
}
.track div:nth-child(2),
.legend span:nth-child(2):before {
  background: var(--purple);
}
.track div:last-child,
.legend span:last-child:before {
  background: #c3c6d2;
}
.report-sheet p {
  margin-top: 6px;
  color: var(--text);
}
.outstanding {
  width: 100%;
  justify-content: flex-start;
  text-align: left;
  padding: 13px 0;
  border-bottom: 1px solid var(--line);
}
.outstanding:hover {
  color: var(--purple);
}
.report select {
  width: auto;
}
</style>
