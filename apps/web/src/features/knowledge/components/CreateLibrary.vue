<script setup lang="ts">
import { ref, computed } from 'vue'
import { act, ui } from '../../../app/studio'
import Modal from '../../../shared/ui/Modal.vue'
const emit = defineEmits<{ close: []; created: [id: string] }>()
const name = ref(''),
  description = ref('')
const busy = computed(() => (ui.pending ? '请等待创建完成' : ''))
const formal = ref(false),
  custodyReason = ref('missing'),
  custodyRecord = ref('')
const initialScope = ref<'selected' | 'team'>('selected')
async function createLibrary() {
  const id = await act(
    {
      op: 'kb.create',
      name: name.value,
      description: description.value,
      scope: initialScope.value,
      formal: formal.value,
      reason: custodyReason.value,
      record: custodyRecord.value,
    },
    '已创建平台知识库，可在 Agent 中启用检索',
  )
  if (id) emit('created', id)
}
</script>
<template>
  <Modal title="新建知识库" :exit="() => emit('close')" :width="540">
    <div class="stack">
      <p class="role-note">有权威原库时请优先选择只读接入。普通知识库用于一般参考，正式制度须经过审批。</p>
      <label class="field"
        ><span>知识库名称</span><input v-model="name" maxlength="40" placeholder="如，门店制度"
      /></label>
      <label class="field"
        ><span>用途说明</span
        ><textarea
          rows="3"
          v-model="description"
          maxlength="140"
          placeholder="让业务团队知道何时使用这份资料"
        />
      </label>
      <label class="field">
        <span>谁能使用这个库</span>
        <select v-model="initialScope">
          <option value="selected">先只给我，建好后再指定人员与岗位</option>
          <option value="team">本团队成员和数字员工都能检索</option>
        </select>
      </label>
      <label class="row"><input type="checkbox" v-model="formal" />自建正式制度库，所有新稿均需审批</label>
      <template v-if="formal">
        <label class="field"
          ><span>独立保管原因</span
          ><select v-model="custodyReason">
            <option value="missing">原库缺少资料</option>
            <option value="unavailable">原库长期无法满足</option>
          </select></label
        >
        <label class="field"
          ><span>独立保管批准编号</span
          ><input v-model="custodyRecord" maxlength="80" placeholder="仅填已获批准的记录编号"
        /></label>
      </template>
      <p class="hint">
        {{
          initialScope === 'selected'
            ? '可在「人员与岗位」按文档授权。发布 Agent 不会自动开放此库。'
            : '本团队所有成员可检索片段，编辑者、发布人和管理员可查看原文。'
        }}
      </p>
    </div>
    <template #footer>
      <Btn class="secondary" :why="busy" @click="emit('close')">关闭</Btn>
      <Btn
        class="primary"
        :why="
          busy ||
          (!name.trim()
            ? '请填写知识库名称'
            : formal && !custodyRecord.trim()
              ? '请先登记独立保管批准编号'
              : '')
        "
        @click="createLibrary"
        >创建</Btn
      >
    </template>
  </Modal>
</template>
<style scoped>
input[type='checkbox'] {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  accent-color: var(--purple);
}
</style>
