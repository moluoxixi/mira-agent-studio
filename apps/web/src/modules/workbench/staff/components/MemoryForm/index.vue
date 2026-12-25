<script setup lang="ts">
import { save } from '../../actions'
import { ref } from 'vue'
import type { EmployeeView } from '@mira/domain/staff'
import type { Lane, StaffMemory } from '@mira/contracts/staff'
import { pending, stopped } from '../../presentation'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{
  employee: EmployeeView
  item?: StaffMemory
  draft?: { lane: Lane; text: string; fromJob?: string; fromCase?: string }
}>()
const emit = defineEmits<{ close: []; done: [] }>()
const lane = ref<Lane>(props.item?.lane || props.draft?.lane || (props.employee.manage ? 'post' : 'personal'))
const text = ref(props.item?.text || props.draft?.text || '')
const pinned = ref(!!props.item?.pinned)
async function submit() {
  const id = await save(
    {
      op: 'remember',
      fromJob: props.draft?.fromJob,
      fromCase: props.draft?.fromCase,
      staff: props.employee.id,
      staffRev: props.employee.rev,
      lane: lane.value,
      text: text.value,
      pinned: pinned.value,
      id: props.item?.id,
      rev: props.item?.rev,
    },
    '记忆已保存，后续任务会按范围引用',
  )
  if (id) emit('done')
}
</script>
<template>
  <Modal :title="item ? '编辑记忆' : '新增记忆'" :exit="() => emit('close')" :width="510">
    <div class="stack">
      <label v-if="!item && !draft && employee.manage" class="field"
        ><span>记忆范围</span>
        <select v-model="lane">
          <option value="post">岗位记忆</option>
          <option value="personal">我的个人记忆</option>
        </select>
      </label>
      <p class="info">
        {{
          lane === 'post'
            ? '岗位记忆由主管和团队管理员维护，仅供这位员工的岗位工作引用。'
            : '个人记忆只供你委托这位员工时使用，不会带入其他人的任务。'
        }}
      </p>
      <label class="field"
        ><span>要让{{ employee.name }}记住什么</span
        ><textarea
          v-model="text"
          rows="5"
          maxlength="500"
          placeholder="例如 交接记录没有负责人时，统一写待确认。"
        />
      </label>
      <label class="row"><input type="checkbox" v-model="pinned" />优先引用这条记忆（最多 3 条）</label>
      <p class="hint">
        保存前请核实内容。不要填写密码、密钥或超出岗位范围的隐私信息。修改或删除后，引用旧记录的待执行任务将停止。
      </p>
    </div>
    <template #footer
      ><button class="secondary" @click="emit('close')">取消</button
      ><Btn
        class="primary"
        :why="pending() || stopped(employee) || (!text.trim() ? '请填写一条可核实的记忆' : '')"
        @click="submit"
        >保存记忆</Btn
      ></template
    >
  </Modal>
</template>
