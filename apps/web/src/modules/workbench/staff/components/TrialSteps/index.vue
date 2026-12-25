<script setup lang="ts">
import { computed } from 'vue'
import { ArrowRight } from '@lucide/vue'
import { type StaffBoard, type EmployeeView } from '@mira/domain/staff'
import { dateTime } from '../../../../../utils/time'
import { admin } from '../../../../../permissions/access'
import { canAssign, pending } from '../../presentation'
const props = defineProps<{
  employee: EmployeeView
  board: Pick<StaffBoard, 'pendingTrial' | 'trials' | 'activationReason'>
  activateWhy: string
}>()
const emit = defineEmits<{ open: [id: string]; assign: []; activate: [] }>()
const trial = computed(() => props.board.pendingTrial)
const trialConfirmed = computed(() => !!props.employee.profile?.trial && !props.board.activationReason)
</script>
<template>
  <section class="trial-strip">
    <div class="row wrap">
      <strong>{{
        trialConfirmed ? '试岗交付已确认' : trial ? '等待核验试岗交付物' : '先交办一件试岗任务'
      }}</strong>
      <span class="push hint">{{ employee.code }}</span>
    </div>
    <ol aria-label="上岗进度">
      <li :class="{ passed: !!board.trials?.length }">交办试岗</li>
      <li :class="{ passed: !!trialConfirmed }">确认交付</li>
      <li>管理员上岗确认</li>
    </ol>
    <p v-if="trialConfirmed && employee.profile?.trial">
      {{ employee.profile.trial.name }} 于 {{ dateTime(employee.profile.trial.at) }} 已确认本工号的交付物。
    </p>
    <p v-else-if="employee.profile?.trial" class="danger-text">{{ board.activationReason }}</p>
    <p v-else>由主管或管理员核验试岗结果。正式上岗后，才能启用计划和已授权的工具操作。</p>
    <div class="row wrap">
      <button v-if="trial" class="primary sm" @click="emit('open', trial)">核验试岗交付物</button>
      <button
        v-else-if="trialConfirmed && employee.profile?.trial"
        class="text-btn"
        @click="emit('open', employee.profile.trial.caseId)"
      >
        查看试岗记录
      </button>
      <Btn v-else class="text-btn" :why="pending() || canAssign(employee)" @click="emit('assign')"
        >开始试岗</Btn
      >
      <Btn v-if="admin" class="secondary sm" :why="activateWhy" @click="emit('activate')"
        >确认上岗<ArrowRight
      /></Btn>
      <small v-else>上岗由团队管理员确认</small>
    </div>
  </section>
</template>
<style scoped>
.trial-strip {
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 16px 18px;
  margin-bottom: 20px;
}
.trial-strip {
  background: var(--paper);
  border-color: var(--lav);
  display: grid;
  gap: 12px;
}
.trial-strip ol {
  padding: 0;
  list-style: none;
  display: flex;
  gap: 5px;
  counter-reset: trial;
}
.trial-strip li {
  flex: 1;
  min-width: 0;
  border-top: 4px solid var(--line);
  padding: 7px 0 0;
  color: var(--text);
  font-size: 12px;
}
.trial-strip li.passed {
  border-color: var(--green);
}
.trial-strip p {
  font-size: 13px;
  color: var(--text);
}
@media (max-width: 620px) {
  .trial-strip {
    padding: 14px;
  }
  .trial-strip li {
    font-size: 11px;
  }
}
</style>
