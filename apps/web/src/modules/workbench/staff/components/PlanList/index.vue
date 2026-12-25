<script setup lang="ts">
import { Plus, ChevronRight, Trash2, Clock3, CalendarClock } from '@lucide/vue'
import { repeatLabels, type StaffPlan } from '@mira/domain/staff'
import { state } from '../../../../../composables/useSession'
import { dateTime } from '../../../../../utils/time'
import { admin } from '../../../../../permissions/access'
defineProps<{ plans: StaffPlan[]; pausedPlan: string; targeted: boolean }>()
const emit = defineEmits<{
  edit: [item?: StaffPlan]
  change: [item: StaffPlan, op: 'removePlan' | 'pausePlan']
  all: []
  open: [key: string]
}>()
</script>
<template>
  <div class="row wrap section-heading">
    <p class="hint grow">按北京时间定期派单，也可由已授权的业务系统触发。</p>
    <Btn class="secondary" :why="pausedPlan" @click="emit('edit')"><Plus />新建计划</Btn>
  </div>
  <div class="info row wrap" v-if="targeted">
    <span class="grow">{{
      pausedPlan ||
      (plans[0]?.repeat === 'event' && !admin ? '业务事件计划需由管理员启用' : '已定位到待办中的计划')
    }}</span>
    <button class="text-btn" @click="emit('all')">查看全部计划</button>
  </div>
  <section v-for="p in plans" :key="p.id" class="staff-entry">
    <div class="row wrap">
      <CalendarClock :size="17" /><strong>{{ p.title }}</strong
      ><span class="chip">{{ p.active ? '已启用' : '已暂停' }}</span>
      <div class="row wrap push" v-if="p.repeat !== 'event' || state.role === 'owner'">
        <button v-if="p.active" class="text-btn" @click="emit('change', p, 'pausePlan')">暂停</button>
        <Btn class="text-btn" :why="pausedPlan" @click="emit('edit', p)">{{
          p.active ? '编辑' : '重新启用'
        }}</Btn>
        <Btn class="ico" tip="删除计划" @click="emit('change', p, 'removePlan')"><Trash2 /></Btn>
      </div>
    </div>
    <p>{{ p.instruction }}</p>
    <div class="row wrap hint">
      <Clock3 :size="15" />{{
        p.repeat === 'weekly' ? '每周' + '日一二三四五六'[p.day] : repeatLabels[p.repeat]
      }}
      {{ p.repeat === 'event' ? p.source : p.time }} · 限 {{ p.hours }} 小时 ·
      {{ p.useMemory === false ? '不参考记忆' : '参考岗位记忆'
      }}<template v-if="p.active && p.repeat !== 'event'"> · 下次 {{ dateTime(p.next) }}</template>
      <button v-if="p.last" class="text-btn push" @click="emit('open', p.last)">
        最近事项<ChevronRight />
      </button>
    </div>
    <p v-if="p.error" class="danger-text">{{ p.error }}</p>
  </section>
  <div v-if="!plans.length" class="staff-blank">
    <CalendarClock />
    <h3>还没有工作计划</h3>
    <p>{{ pausedPlan || '设置周期计划，或由管理员连接业务事件。' }}</p>
  </div>
</template>
