<script setup lang="ts">
import { save } from '../../actions'
import { staffApi } from '../../client'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { caseLabels, type EmployeeView } from '@mira/domain/staff'
import type { StaffHandover } from '@mira/contracts/staff'
import { state, team } from '../../../../../composables/useSession'
import { pending } from '../../presentation'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{ employee: EmployeeView }>()
const emit = defineEmits<{ close: []; done: [] }>()
const people = team.value.members.filter((m) => !m.digital && m.id !== props.employee.profile?.manager)
const to = ref(people[0]?.id || ''),
  preview = shallowRef<StaffHandover>(),
  error = ref('')
const cases = ref<string[]>([]),
  plans = ref<string[]>([]),
  memories = ref<string[]>([]),
  checked = ref(false)
const t = team.value.id,
  user = state.value.me.id
let seq = 0
async function load() {
  const n = ++seq
  checked.value = false
  preview.value = undefined
  cases.value = []
  plans.value = []
  memories.value = []
  error.value = ''
  if (!to.value) return
  try {
    const result = await staffApi(t, user).preview(props.employee.id, to.value)
    if (seq === n) preview.value = result
  } catch (e) {
    if (seq === n) error.value = (e as Error).message
  }
}
watch(to, load, { immediate: true })
onBeforeUnmount(() => {
  seq++
})
const why = computed(
  () =>
    pending() ||
    (!to.value
      ? '请先邀请另一位真人成员，再指定主管'
      : !preview.value
        ? '请先读取当前交接清单，失败时请重新加载'
        : !checked.value
          ? '请核对选中范围并勾选确认'
          : ''),
)
async function submit() {
  if (!preview.value || why.value) return
  const id = await save(
    {
      op: 'handover',
      id: props.employee.id,
      rev: props.employee.rev,
      manager: to.value,
      stamp: preview.value.stamp,
      cases: cases.value,
      plans: plans.value,
      memories: memories.value,
    },
    '交接完成，计划已暂停，需重新启用',
  )
  if (id) emit('done')
  else await load()
}
</script>
<template>
  <Modal title="交接岗位" :width="620" :exit="() => emit('close')">
    <div class="stack handover">
      <div>
        <h3>{{ employee.name }} · {{ employee.code }}</h3>
        <p class="hint">现任主管 {{ employee.managerName }}。个人委托与个人记忆不进入交接清单。</p>
      </div>
      <label v-if="people.length" class="field"
        ><span>新主管</span
        ><select v-model="to">
          <option v-for="m in people" :key="m.id" :value="m.id">{{ m.name }}</option>
        </select></label
      >
      <p class="info warn" v-else>团队里还没有其他真人成员，请先在团队与权限中邀请成员。</p>
      <template v-if="preview">
        <p class="info">
          请逐项勾选。新主管只接收获准的未结岗位事项、计划和独立记录的岗位记忆。原交付物和据此保存的记忆会封存，正在执行的任务转人工，计划须重新启用。
        </p>
        <div class="checklist" @change="checked = false">
          <h4>岗位事项 · 已选 {{ cases.length }} / {{ preview.cases.length }}</h4>
          <label v-for="c in preview.cases" :key="c.id" class="row">
            <input type="checkbox" :value="c.id" v-model="cases" /><span class="grow">{{ c.title }}</span
            ><small>{{ caseLabels[c.status] }}</small>
          </label>
          <h4>工作计划 · 已选 {{ plans.length }} / {{ preview.plans.length }}</h4>
          <label v-for="p in preview.plans" :key="p.id" class="row"
            ><input type="checkbox" :value="p.id" v-model="plans" />{{ p.title }}</label
          >
          <h4>岗位记忆 · 已选 {{ memories.length }} / {{ preview.memories.length }}</h4>
          <label v-for="m in preview.memories" :key="m.id" class="row"
            ><input type="checkbox" :value="m.id" v-model="memories" /><span>{{ m.text }}</span></label
          >
        </div>
        <p class="hint">
          未选事项和计划留给管理员处理，未选记忆将封存。协办邀请撤回，已接单的协办独立办理，停止回传。额外接收人须重新指定。新主管如已是管理员，会保留原有岗位管理权。
        </p>
        <label class="row"
          ><input type="checkbox" v-model="checked" />已核对接收人和上述范围，同意停止自动办理</label
        >
      </template>
      <div v-else-if="error" class="row wrap">
        <p class="danger-text">{{ error }}</p>
        <button class="text-btn" @click="load">重新加载</button>
      </div>
      <p v-else-if="people.length" class="hint">正在读取可交接的岗位工作…</p>
    </div>
    <template #footer
      ><button class="secondary" @click="emit('close')">取消</button
      ><Btn class="primary" :why="why" @click="submit">确认交接</Btn></template
    >
  </Modal>
</template>
<style scoped>
.handover {
  overflow-wrap: anywhere;
}
.handover h3 {
  margin-bottom: 6px;
}
.checklist h4 {
  border-top: 1px solid var(--line);
  padding: 12px 0;
}
.checklist label {
  padding: 4px 0 10px;
}
.checklist small {
  white-space: nowrap;
}
</style>
