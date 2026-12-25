<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check } from '@lucide/vue'
import type { EmployeeView, CaseDetail } from '@mira/domain/staff'
import { pending, canAssign } from '../../presentation'
import { save } from '../../actions'
import { useAssignment } from '../../composables/useAssignment'
import Modal from '../../../../../components/Modal/index.vue'
import AssignmentOptions from '../AssignmentOptions/index.vue'

const props = defineProps<{ employee: EmployeeView; item: CaseDetail }>()
const emit = defineEmits<{ done: [id: string]; close: [] }>()
const e = props.employee
const item = props.item
const draft = useAssignment(e, ref(item.lane), item.agent)
const { available, agent } = draft
const text = ref('')
const useMemory = ref(true)
const usePrevious = ref(false)
const last = item.outputs.at(-1)
const previous = computed(() => {
  if (!last?.answer || last.hidden || last.status !== 'done' || last.id !== item.job) return
  const selected = available.value.find((a) => a.id === agent.value)
  if (selected && last.agent === selected.id && last.v === selected.v) return last
})
watch(
  agent,
  () => {
    usePrevious.value = false
  },
  { flush: 'sync' },
)
const why = computed(
  () =>
    pending() ||
    canAssign(e) ||
    (!agent.value
      ? '当前范围没有可用的 Agent，请联系管理员核对岗位授权'
      : !text.value.trim()
        ? '请填写本轮任务与新增材料'
        : draft.blocked.value),
)
async function submit() {
  if (why.value) return
  const id = await save(
    {
      op: 'run',
      staff: e.id,
      staffRev: e.rev,
      id: item.id,
      rev: item.rev,
      title: item.title,
      lane: item.lane,
      text: text.value,
      agent: agent.value,
      useMemory: useMemory.value,
      previous: usePrevious.value ? previous.value?.id : undefined,
      ...draft.submission(),
    },
    '已提交本轮任务，等待执行',
  )
  if (id) emit('done', id)
}
</script>
<template>
  <Modal title="继续办理" :exit="() => emit('close')" :width="600">
    <div class="stack">
      <div class="row wrap">
        <strong>{{ e.name }}</strong><span class="hint">{{ e.department }} · {{ e.title }}</span>
      </div>
      <p class="info">
        {{
          item.lane === 'post'
            ? '沿用岗位授权，事项由管理员和主管共同管理。'
            : '沿用个人委托，仅使用你和岗位共同获准的资料与操作。'
        }}
      </p>
      <label class="field"
        ><span>执行 Agent</span>
        <select v-model="agent">
          <option v-if="!available.length" value="">这个范围暂无可用的 Agent</option>
          <option v-for="a in available" :key="a.id" :value="a.id">{{ a.name }} · v{{ a.v }}</option>
        </select>
      </label>
      <strong>{{ item.title }}</strong>
      <label class="field"
        ><span>本轮任务与新增材料</span>
        <textarea v-model="text" maxlength="5000" rows="4" placeholder="说明新增事实和这次需要核对的内容。" />
        <small class="hint"
          >默认只使用本轮输入、所选附件和获准记忆。上轮附件、工具操作和内部记录不会自动带入。</small
        >
      </label>
      <label class="row"
        ><input type="checkbox" v-model="useMemory" />本轮参考{{
          item.lane === 'post' ? '岗位记忆' : '我的个人记忆'
        }}（最多 5 条）</label
      >
      <div v-if="previous?.answer" class="info">
        <label class="row"
          ><input type="checkbox" v-model="usePrevious" />让同一个 Agent 参考上一轮结果{{
            previous.answer.length > 1500 ? '的前 1500 字' : ''
          }}</label
        >
        <p class="hint" v-if="usePrevious">上轮结果可能包含当时引用的记忆。工具操作需要重新选择和确认。</p>
      </div>
      <AssignmentOptions :draft="draft" />
    </div>
    <template #footer>
      <button class="secondary" @click="emit('close')">取消</button>
      <Btn class="primary" :why="why" @click="submit"><Check />提交本轮任务</Btn>
    </template>
  </Modal>
</template>
