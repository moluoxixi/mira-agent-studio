<script setup lang="ts">
import Modal from '../../../../../components/Modal/index.vue'
import { computed, ref } from 'vue'
import { isEditor, roles } from '@mira/domain/types'
import { team } from '../../../../../composables/useSession'
import { ui, close } from '../../../../../composables/useUi'
import { act } from '../../../../../composables/useWorkspace'
const a = team.value.agents.find((a) => a.id === ui.payload?.id)
const recipient = ref('')
const why = computed(() => {
  if (!a) return '找不到该助手，请重新选择助手'
  if (ui.pending) return '正在处理，请等待当前操作完成'
  if (!recipient.value) return '请选择一位编辑者或发布人。暂无候选时，请先邀请成员'
  return ''
})
async function submit() {
  if (!a || why.value) return
  if (await act({ op: 'agent.transfer', id: a.id, rev: a.rev, owner: recipient.value }, '已移交负责人'))
    close()
}
</script>
<template>
  <Modal title="移交负责人" :width="465">
    <div class="stack">
      <p>转交后，新负责人可使用此助手，包括「仅负责人」的在线版本。</p>
      <label class="field"
        ><span>新负责人</span
        ><select v-model="recipient">
          <option value="">选择负责人</option>
          <option
            v-for="m in team.members.filter((m) => m.id !== a?.owner && isEditor(m.role))"
            :key="m.id"
            :value="m.id"
          >
            {{ m.name }} · {{ roles[m.role] }} · {{ m.id.slice(-5) }}
          </option>
        </select></label
      >
    </div>
    <template #footer>
      <button class="secondary" @click="close">取消</button>
      <Btn class="primary" :why="why" @click="submit">确认移交</Btn>
    </template></Modal
  >
</template>
