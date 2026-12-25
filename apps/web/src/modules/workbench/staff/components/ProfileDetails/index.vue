<script setup lang="ts">
import { ChevronRight, Bot } from '@lucide/vue'
import type { EmployeeStatus } from '@mira/contracts/staff'
import type { StaffBoard, EmployeeView } from '@mira/domain/staff'
import { team } from '../../../../../composables/useSession'
import { go } from '../../../../../router/navigation'
import { dateTime } from '../../../../../utils/time'
import { admin } from '../../../../../permissions/access'
import { stopped, pending } from '../../presentation'
defineProps<{
  employee: EmployeeView
  board: Pick<StaffBoard, 'activationReason' | 'trials'>
  activateWhy: string
}>()
const emit = defineEmits<{ open: [id: string]; trial: []; status: [next: EmployeeStatus] }>()
</script>
<template>
  <section class="staff-entry first">
    <h3>岗位职责</h3>
    <p>{{ employee.duties }}</p>
    <div class="hint">
      负责人 {{ employee.managerName }} ·
      {{ employee.until ? '授权至 ' + dateTime(employee.until) : '未设置到期时间' }}
    </div>
  </section>
  <section v-if="employee.profile" class="staff-entry">
    <h3>试岗与交接</h3>
    <p v-if="employee.profile.trial">
      {{ employee.profile.trial.name }} 于 {{ dateTime(employee.profile.trial.at) }} 核验通过 · Agent v{{
        employee.profile.trial.v
      }}
    </p>
    <p v-else>{{ board.activationReason || '请先完成试岗交付核验。' }}</p>
    <button
      v-if="employee.profile.trial && board.trials?.some((c) => c.id === employee?.profile?.trial?.caseId)"
      class="text-btn"
      @click="emit('open', employee.profile.trial.caseId)"
    >
      查看试岗交付物<ChevronRight />
    </button>
    <button v-else-if="employee.status === 'trial'" class="text-btn" @click="emit('trial')">
      前往试岗<ChevronRight />
    </button>
    <p v-if="employee.profile.handover">
      最近一次交接于 {{ dateTime(employee.profile.handover.at) }}，共移交
      {{ employee.profile.handover.count }} 件岗位工作。
    </p>
    <p v-if="admin" class="hint">
      更换主管请使用「交接岗位」逐项授权。直接编辑主管不会移交旧事项，未选岗位记忆会封存。岗位职责、Agent
      或工具范围变化后需重新试岗。
    </p>
  </section>
  <section class="staff-entry">
    <h3>已分配的 Agent</h3>
    <div v-for="a in employee.abilities" :key="a.id" class="row wrap agent-row">
      <Bot :size="17" /><strong>{{ a.name }}</strong
      ><small>v{{ a.v }}</small>
      <span class="hint">{{ a.tools.length }} 项工具授权</span>
      <span class="push hint" :class="{ 'danger-text': !a.ready }">{{
        a.ready ? '已授权' : stopped(employee) ? '已暂停' : '版本或范围已变化'
      }}</span>
    </div>
    <p v-if="!employee.abilities.length" class="hint">暂无可用能力。请管理员在档案中绑定已发布的 Agent。</p>
    <template v-for="a in employee.abilities" :key="'scope-' + a.id">
      <div v-for="g in a.tools" :key="g.service.id + g.cap.id" class="hint scope-line">
        {{ a.name }} · {{ g.service.name }} · {{ g.cap.name }} ·
        {{ g.limit || (employee.manage ? '由业务系统核验数据范围' : '执行时核验岗位和个人权限') }}
      </div>
    </template>
  </section>
  <section v-if="employee.profile" class="staff-entry">
    <h3>个人委托权限</h3>
    <p>主管和管理员可以办理岗位工作。其他受邀成员只能提交个人委托，彼此的记忆和结果独立。</p>
    <div class="row wrap">
      <span
        class="chip"
        v-for="m in team.members.filter((m) => employee?.profile?.dispatchers.includes(m.id))"
        :key="m.id"
        >{{ m.name }}</span
      >
      <span v-if="!employee.profile.dispatchers.length" class="hint">没有额外授权的成员</span>
    </div>
  </section>
  <section class="staff-entry" v-if="admin">
    <div class="row wrap">
      <button class="text-btn" @click="go('usage')">成员用量与预算<ChevronRight /></button>
      <button class="text-btn" @click="go('runs')">运行记录<ChevronRight /></button>
    </div>
    <div v-if="employee.status !== 'retired'" class="row wrap status-actions">
      <Btn
        v-if="employee.status !== 'active'"
        class="primary"
        :why="activateWhy"
        @click="emit('status', 'active')"
        >{{ employee.status === 'paused' ? '恢复上岗' : '确认上岗' }}</Btn
      >
      <Btn
        v-if="employee.status !== 'trial' && board.activationReason"
        class="secondary"
        :why="pending() || (employee.until && employee.until <= Date.now() ? '请先编辑档案延长岗位授权' : '')"
        @click="emit('status', 'trial')"
        >重新试岗</Btn
      >
      <button v-if="employee.status !== 'paused'" class="secondary" @click="emit('status', 'paused')">
        停用并交接
      </button>
      <button class="text-btn danger-text push" @click="emit('status', 'retired')">办理离岗</button>
    </div>
  </section>
</template>
