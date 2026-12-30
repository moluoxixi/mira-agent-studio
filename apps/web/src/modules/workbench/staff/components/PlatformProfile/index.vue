<script setup lang="ts">
import { NInput } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, ref } from 'vue'
import { Plus } from '@lucide/vue'
import { can } from '../../../../../utils/request/platform.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { ui } from '../../../../../composables/useUi.ts'
import { leave } from '../../../../../router/navigation.ts'
import { handoverPreview, type Commit, type HandoverPreview } from '../../client.ts'
import { roleLabel, formatTime, type Assignment, type Employee, type Options } from '../../plan.ts'
const props = defineProps<{
  employee: Employee
  manager: boolean
  options: Options
  wait: string
  commit: Commit
}>()
const actions = {
  hire: '确认上岗',
  pause: '停用岗位',
  resume: '恢复岗位',
  retire: '确认离岗',
  handover: '交接主管',
  bind: '绑定派工',
  revoke: '撤回派工',
}
type Action = keyof typeof actions
const { busy, run, error } = useOperation()
const wait = computed(() => props.wait || (busy.value ? '正在核对交接范围，请稍候' : ''))
const task = ref<Action>()
const mode = ref<'position' | 'delegated'>('position'),
  basisId = ref(''),
  until = ref(''),
  to = ref('')
const assigned = ref<Assignment>()
const preview = ref<HandoverPreview>()
const release = computed(() => props.options.releases.find((r) => r.basisId === basisId.value))
const invalid = computed(() => {
  if (wait.value) return wait.value
  if (task.value === 'bind') {
    if (!release.value) return '请选择已开放的岗位助手版本'
    if (!(Date.parse(until.value) > Date.now()) || Date.parse(until.value) > release.value.expiresMs)
      return '请将委托截止时间设在当前时间之后且不超过发布授权期限'
  }
  if (task.value === 'handover' && !preview.value) return '请先选择接任人并核对交接范围'
  return ''
})
function cancel() {
  ui.dirty = false
  task.value = undefined
  preview.value = undefined
  assigned.value = undefined
}
function start(action: Action, role?: Assignment) {
  if (!leave() || wait.value) return
  cancel()
  task.value = action
  assigned.value = role
  mode.value = props.manager ? 'position' : 'delegated'
  basisId.value = ''
  until.value = ''
  to.value = ''
}
async function inspect() {
  const next = to.value
  preview.value = undefined
  await run(async () => {
    const info = await handoverPreview(props.employee.staffId, next)
    if (next === to.value && task.value === 'handover') preview.value = info
  })
}
async function save() {
  const op = task.value
  if (!op || invalid.value) return
  const { staffId, revision: expectedRevision, verifiedCaseId } = props.employee
  const input =
    op === 'revoke'
      ? { assignmentId: assigned.value!.assignmentId, expectedRevision }
      : {
          staffId,
          expectedRevision,
          ...(op === 'bind'
            ? {
                mode: mode.value,
                basisId: basisId.value,
                agentId: release.value!.agentId,
                version: release.value!.version,
                expiresMs: Date.parse(until.value),
              }
            : op === 'handover'
              ? { supervisor: to.value, digest: preview.value!.digest }
              : op === 'hire'
                ? { caseId: verifiedCaseId }
                : {}),
        }
  const reply = await props.commit(
    op === 'bind' ? 'assignments/bind' : op === 'revoke' ? 'assignments/revoke' : op,
    input,
    actions[op] + '已完成。',
  )
  if (reply) cancel()
}
</script>
<template>
  <div class="p-stack">
    <div v-if="can('staff.admin')" class="p-row">
      <Btn
        v-if="employee.state === 'trial'"
        type="primary"
        :why="wait || (!employee.verifiedCaseId && '须由本岗主管完成试岗核验后再确认上岗')"
        @click="start('hire')"
        >确认上岗</Btn
      >
      <Btn
        v-if="employee.state !== 'retired'"
        :why="
          wait ||
          (!options.supervisors.some((id) => id !== employee.supervisor) &&
            '当前空间没有其他在职主管，登记接任人后可交接')
        "
        @click="start('handover')"
        >交接主管</Btn
      >
      <Btn
        v-if="['trial', 'active'].includes(employee.state)"
        type="error"
        ghost
        :why="wait"
        @click="start('pause')"
        >停用岗位</Btn
      >
      <template v-if="employee.state === 'paused'">
        <Btn :why="wait" @click="start('resume')">恢复岗位</Btn>
        <Btn type="error" ghost :why="wait" @click="start('retire')">离岗</Btn>
      </template>
    </div>
    <div class="p-between">
      <strong>有效派工 · {{ employee.assignments.length }}</strong>
      <Btn
        v-if="can('staff.assign') && (employee.state === 'active' || (employee.state === 'trial' && manager))"
        :why="wait || (!options.releases.length && '请先为当前空间开通用于岗位的助手发布版本')"
        @click="start('bind')"
        ><Plus />绑定派工</Btn
      >
    </div>
    <p v-if="!employee.assignments.length" class="p-muted">
      暂无可用派工。绑定时需明确执行身份、助手版本与有效期。
    </p>
    <div class="p-between grant" v-for="role in employee.assignments" :key="role.assignmentId">
      <div>
        <strong>{{ roleLabel(role) }}</strong>
        <p class="p-muted">有效至 {{ formatTime(role.expiresMs) }}（北京时间）</p>
      </div>
      <Btn
        type="error"
        ghost
        v-if="can('staff.assign') && (role.mode === 'delegated' || manager)"
        :why="wait"
        @click="start('revoke', role)"
        >撤回</Btn
      >
    </div>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
    <section v-if="task" class="p-stack grant" @input="ui.dirty = true">
      <h3>{{ actions[task] }}</h3>
      <template v-if="task === 'bind'">
        <label class="p-field"
          >执行身份
          <BaseSelect
            v-model:value="mode"
            @update:value="ui.dirty = true"
            :options="[
              ...(manager ? [{ value: 'position', label: '岗位独立身份' }] : []),
              ...(employee.state === 'active' ? [{ value: 'delegated', label: '本人限时委托' }] : []),
            ]"
          />
        </label>
        <p class="p-muted">
          {{
            mode === 'delegated'
              ? '只在本人委托范围和有效期内办理。撤回后将停止相关计划。'
              : '岗位使用独立授权。创建者退出后，有效计划仍可继续。'
          }}
        </p>
        <label class="p-field"
          >已开放的助手版本<BaseSelect
            v-model:value="basisId"
            @update:value="ui.dirty = true"
            :options="[
              { value: '', label: '选择版本' },
              ...options.releases.map((version) => ({
                value: version.basisId,
                label:
                  version.title +
                  ' · ' +
                  version.agentId +
                  ' 第 ' +
                  version.version +
                  ' 版 · ' +
                  formatTime(version.expiresMs) +
                  ' 到期',
              })),
            ]"
        /></label>
        <label class="p-field"
          >派工截止时间（本地时间）<NInput
            placeholder=""
            v-model:value="until"
            :input-props="{ type: 'datetime-local' }"
        /></label>
        <p class="p-muted">同一身份和助手已有派工时，新的绑定只用于后续交办，原任务保留原版本。</p>
      </template>
      <template v-if="task === 'handover'">
        <div class="p-row">
          <label for="staff-successor">接任主管</label>
          <BaseSelect
            id="staff-successor"
            v-model:value="to"
            @update:value="
              () => {
                preview = undefined
                ui.dirty = true
              }
            "
            :options="[
              { value: '', label: '选择接任人' },
              ...options.supervisors
                .filter((id) => id !== employee.supervisor)
                .map((person) => ({ value: person, label: person })),
            ]"
          />
          <Btn :why="wait || (!to && '请先选择接任人')" @click="inspect">预览交接</Btn>
        </div>
        <p v-if="preview" role="status">
          移交 {{ preview.cases }} 个未结事项、{{ preview.memories }} 条岗位记忆和
          {{ preview.plans }} 条计划的责任。岗位和计划将暂停。新主管不会获得私人记忆或前任授权。
        </p>
      </template>
      <p v-if="task === 'hire'">
        本岗主管已核验试岗事项 {{ employee.verifiedCaseId }}。上岗后才可配置日常计划和个人委托。
      </p>
      <p v-if="task === 'pause'">将停止所有新派工并暂停计划。未结岗位事项转为人工接管，私人委托不再继续。</p>
      <p v-if="task === 'retire'">请先结清所有在途责任。离岗后保留工号和必要历史，无法恢复。</p>
      <p v-if="task === 'resume'">恢复后需重新绑定派工，不会自动补办暂停期间的事项。</p>
      <p v-if="task === 'revoke' && assigned">确认撤回 {{ roleLabel(assigned) }}？使用该派工的计划将停止。</p>
      <div class="p-actions">
        <Btn :why="wait" @click="cancel">取消</Btn>
        <Btn
          :type="['retire', 'pause', 'revoke'].includes(task) ? 'error' : 'primary'"
          :why="invalid"
          @click="save"
          >{{ actions[task] }}</Btn
        >
      </div>
    </section>
  </div>
</template>
<style scoped>
.grant {
  border-top: 1px solid var(--line);
  padding-top: 15px;
}
.grant p {
  margin-top: 5px;
}
</style>
