<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NCheckbox, NInput } from 'naive-ui'
import BaseNumber from '../../../../../components/BaseNumber/index.vue'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, ref } from 'vue'
import { CalendarClock, Plus } from '@lucide/vue'
import { can } from '../../../../../utils/request/platform.ts'
import { ui } from '../../../../../composables/useUi.ts'
import { leave } from '../../../../../router/navigation.ts'
import type { Commit } from '../../client.ts'
import {
  checkedPlan,
  formatTime,
  roleLabel,
  type Employee,
  type Options,
  type PlanForm,
  type Plan,
  type PlanKind,
} from '../../plan.ts'
const props = defineProps<{
  employee: Employee
  manager: boolean
  options: Options
  wait: string
  commit: Commit
}>()
const labels: Record<PlanKind, string> = {
  daily: '每天',
  weekdays: '周一至周五',
  weekly: '每周',
  event: '收到事件时',
}
const days = ['一', '二', '三', '四', '五', '六', '日']
const results: Record<string, string> = {
  accepted: '已受理',
  skipped: '已跳过',
  caught_up: '已补办',
  review_required: '需重新核对派工与预算',
  revoked: '派工已失效，请重新配置',
}
const roles = computed(() =>
  props.employee.assignments.filter(
    (r) => r.expiresMs > Date.now() && (props.manager || r.mode === 'delegated'),
  ),
)
const draft = ref<PlanForm>()
const inventory = computed(
  () => roles.value.find((r) => r.assignmentId === draft.value?.assignmentId)?.inventory ?? [],
)
function resetInventory() {
  ui.dirty = true
  if (draft.value) draft.value.inventoryId = ''
}
function chooseInventory() {
  ui.dirty = true
  if (draft.value?.inventoryId) draft.value.useMemory = false
}
const editing = ref(0)
const result = ref('')
function edit(row?: Plan) {
  if (!leave()) return
  result.value = ''
  editing.value = row?.revision ?? 0
  draft.value = {
    planId: '',
    kind: 'daily',
    assignmentId: row ? '' : (roles.value[0]?.assignmentId ?? ''),
    text: '',
    hours: 24,
    time: '09:00',
    weekday: 1,
    source: '',
    catchup: false,
    useMemory: false,
    inventoryId: '',
    ...row,
  }
}
function cancel() {
  draft.value = undefined
  ui.dirty = false
}
async function save() {
  if (!draft.value || issue.value) return
  const spec = checkedPlan(draft.value)
  if (
    spec &&
    (await props.commit(
      'plans/save',
      { staffId: props.employee.staffId, expectedRevision: editing.value, ...spec },
      '已保存并启用新规则。',
    ))
  )
    cancel()
}
async function trigger(row: Plan) {
  result.value = ''
  const reply = await props.commit('plans/triggerOnce', { planId: row.planId }, '已按计划时间核对本次派工。')
  if (reply)
    result.value =
      reply.state === 'skipped'
        ? '已跳过逾期事项。'
        : (reply.duplicate ? '已受理过，原事项为 ' : '已生成事项 ') + reply.caseId
}
const issue = computed(() => {
  const data = draft.value
  if (!data || !roles.value.some((r) => r.assignmentId === data.assignmentId)) return '请选择有效派工'
  if (data.inventoryId && !inventory.value.some((r) => r.id === data.inventoryId))
    return '该盘点派工已失效，请重新选择可用授权'
  if (data.kind === 'event' && !props.options.sources.includes(data.source)) return '请选择已登记的事件来源'
  return checkedPlan(data) ? '' : '请填写计划编号、触发时间、交办内容和 1 至 744 小时的办理时限'
})
</script>
<template>
  <div class="p-stack">
    <header class="p-between">
      <h3 class="p-row"><CalendarClock />计划与事件</h3>
      <Btn
        v-if="can('staff.plan') && !draft"
        type="primary"
        :why="
          wait ||
          (!roles.length && '请先在档案中绑定有效派工') ||
          (employee.plans.length >= 24 && '每个岗位最多 24 个计划，请编辑现有规则')
        "
        @click="edit()"
        ><Plus />新建计划</Btn
      >
    </header>
    <p class="p-muted">定时计划按北京时间执行。事件计划只由已登记的来源触发，同一事件只生成一件事项。</p>
    <section v-if="draft" class="p-stack" @input="ui.dirty = true">
      <h3 v-if="editing">编辑 {{ draft.planId }} · 第 {{ editing }} 版</h3>
      <label v-else class="p-field"
        >计划编号<TrimInput
          v-model="draft.planId"
          maxlength="96"
          placeholder="使用字母、数字、连字符或下划线"
      /></label>
      <label class="p-field"
        >执行派工<BaseSelect
          v-model:value="draft.assignmentId"
          @update:value="resetInventory"
          :options="[
            { value: '', label: '请选择有效派工' },
            ...roles.map((role) => ({ value: role.assignmentId, label: roleLabel(role) })),
          ]"
      /></label>
      <label v-if="inventory.length || draft.inventoryId" class="p-field"
        >办理方式
        <BaseSelect
          v-model:value="draft.inventoryId"
          @update:value="chooseInventory"
          :options="[
            { value: '', label: '交给助手处理' },
            ...inventory.map((item) => ({
              value: item.id,
              label: '按企业授权核对库存 · ' + item.sku + ' · ' + item.id,
            })),
          ]"
        />
      </label>
      <p class="p-muted" v-if="draft.inventoryId">
        仅查询授权商品，按原回执办结。不会调用模型或使用人工记忆。
      </p>
      <div class="p-grid">
        <label class="p-field"
          >触发条件<BaseSelect v-model:value="draft.kind" @update:value="ui.dirty = true" :options="labels"
        /></label>
        <label v-if="draft.kind === 'weekly'" class="p-field"
          >星期<BaseSelect
            v-model:value="draft.weekday"
            @update:value="ui.dirty = true"
            :options="days.map((day, i) => ({ value: i + 1, label: '星期' + day }))"
        /></label>
        <label v-if="draft.kind !== 'event'" class="p-field"
          >触发时间<NInput placeholder="" v-model:value="draft.time" :input-props="{ type: 'time' }"
        /></label>
        <label v-else class="p-field"
          >事件来源<BaseSelect
            v-model:value="draft.source"
            @update:value="ui.dirty = true"
            :options="[
              { value: '', label: options.sources.length ? '选择来源' : '请先登记事件来源' },
              ...options.sources.map((id) => ({ value: id, label: id })),
            ]"
        /></label>
        <label class="p-field"
          >办理时限（小时）<BaseNumber :min="1" :max="744" v-model="draft.hours"
        /></label>
      </div>
      <label class="p-field"
        >交办内容<NInput type="textarea" v-model:value="draft.text" :rows="4" maxlength="16000"
      /></label>
      <NCheckbox
        v-if="draft.kind !== 'event'"
        v-model:checked="draft.catchup"
        @update:checked="ui.dirty = true"
        >错过触发时间时，补办仍在时限内的最近一次</NCheckbox
      >
      <NCheckbox
        v-if="!draft.inventoryId && can('staff.memory')"
        v-model:checked="draft.useMemory"
        @update:checked="ui.dirty = true"
        >采用本次派工有权读取的人工记忆</NCheckbox
      >
      <p class="p-muted">保存后立即启用，从下一次触发起生效。</p>
      <div class="p-actions">
        <Btn :why="wait" @click="cancel">取消</Btn
        ><Btn type="primary" :why="wait || issue" @click="save">保存并启用</Btn>
      </div>
    </section>
    <template v-else>
      <p v-if="result" role="status">{{ result }}</p>
      <p class="p-muted" v-if="!employee.plans.length">
        还没有可见计划。绑定派工后，可安排定时事项或通过事件交办。
      </p>
      <article class="p-stack plan" v-for="row in employee.plans" :key="row.planId">
        <header class="p-between">
          <strong>{{ row.planId }}</strong><span class="p-badge">{{
            row.enabled ? '运行中' : '已暂停'
          }}</span>
        </header>
        <p>
          {{ labels[row.kind] }} {{ row.weekday ? '星期' + days[row.weekday - 1] : '' }}
          {{ row.source || row.time }} · 第 {{ row.revision }} 版
        </p>
        <p v-if="row.text">{{ row.text }}</p>
        <p v-if="row.inventoryId">按企业授权核对库存 · {{ row.inventoryId }}</p>
        <p v-if="row.enabled && row.nextDue" class="p-muted">下次触发 {{ formatTime(row.nextDue) }}</p>
        <p class="p-muted" v-if="row.lastDecision">
          {{ row.lastSlot ? formatTime(row.lastSlot) : '' }} {{ results[row.lastDecision] || '请核对派工' }}
        </p>
        <p class="p-muted" v-if="row.skippedCount && row.lastSkippedMs">
          累计跳过 {{ row.skippedCount }} 期，最近一次应执行时间为 {{ formatTime(row.lastSkippedMs) }}。
        </p>
        <div class="p-row" v-if="row.text">
          <Btn v-if="can('staff.plan')" :why="wait" @click="edit(row)">编辑</Btn>
          <Btn
            v-if="can('staff.plan')"
            :why="wait"
            @click="
              commit(
                'plans/toggle',
                { planId: row.planId, expectedRevision: row.revision, enabled: !row.enabled },
                row.enabled ? '已暂停计划。' : '已启用，按下一次计划时间执行。',
              )
            "
            >{{ row.enabled ? '暂停' : '启用' }}</Btn
          >
          <Btn
            v-if="can('staff.trigger') && row.enabled && row.kind !== 'event'"
            :why="wait"
            @click="trigger(row)"
            >核对到期事项</Btn
          >
        </div>
        <Btn
          v-else-if="
            can('staff.plan') && (row.lastDecision === 'review_required' || row.lastDecision === 'revoked')
          "
          :why="wait || (!roles.length && '请在档案与派工中绑定有效派工后，重新配置计划')"
          @click="edit(row)"
          >重新配置</Btn
        >
      </article>
    </template>
  </div>
</template>
<style scoped>
.plan {
  padding-top: 15px;
  border-top: 1px solid var(--line);
  overflow-wrap: anywhere;
}
</style>
