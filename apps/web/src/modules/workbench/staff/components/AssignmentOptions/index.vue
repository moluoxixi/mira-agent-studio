<script setup lang="ts">
import { ref } from 'vue'
import { Paperclip, Cable, X } from '@lucide/vue'
import { state } from '../../../../../composables/useSession'
import { acceptFiles } from '../../../../../utils/files/extract'
import { Operation } from '../../../../management/business/ui'
import type { Assignment } from '../../composables/useAssignment'

const props = defineProps<{ draft: Assignment }>()
const {
  files,
  attachmentWhy,
  addFiles,
  tool,
  tools,
  op,
  toolOpen,
  confirmed,
  approval,
  approvalNeeded,
  reason,
  change,
} = props.draft
const picker = ref<HTMLInputElement>()
function pick() {
  const el = picker.value
  if (!el) return
  const list = Array.from(el.files || [])
  el.value = ''
  void addFiles(list)
}
</script>
<template>
  <div class="row wrap">
    <input hidden ref="picker" type="file" :accept="acceptFiles" multiple @change="pick" />
    <Btn class="secondary" :why="attachmentWhy" @click="picker?.click()">
      <Paperclip :size="15" />添加附件
    </Btn>
    <button v-if="tools.length" class="secondary" @click="toolOpen = true">
      <Cable />{{ op ? '修改' : '选择' }} MCP 操作
    </button>
    <span v-else class="hint">仅使用已获准的参考资料</span>
  </div>
  <p v-if="state.originals && files.length" class="hint">
    交办时加密保存原件，含隐藏内容。员工只接收提取文字。
  </p>
  <div v-for="(file, i) in files" :key="i" class="row">
    <span class="ellipsis">{{ file.name }}</span><small>{{ file.text.length }} 字</small>
    <Btn class="ico" :aria-label="'移除附件 ' + file.name" tip="移除附件" @click="files.splice(i, 1)"
      ><X
    /></Btn>
  </div>
  <section v-if="op" class="info">
    <div class="row">
      <strong>{{ tool?.service.name }} · {{ tool?.cap.name }}</strong>
      <button class="text-btn push" @click="change()">移除操作</button>
    </div>
    <p v-if="tool?.limit">{{ tool.limit }}</p>
    <pre class="preview-text">{{ JSON.stringify(op.args, null, 2) }}</pre>
    <label class="row"><input type="checkbox" v-model="confirmed" />已核对参数，确认执行本次操作</label>
  </section>
  <slot />
  <label v-if="!approvalNeeded" class="row"
    ><input type="checkbox" v-model="approval" />提交审批后再执行</label
  >
  <label v-if="approvalNeeded || approval" class="field">
    <span>申请说明</span>
    <textarea
      v-model="reason"
      rows="2"
      maxlength="240"
      placeholder="由另一位有权成员审核，请勿填写敏感信息。"
    />
  </label>
  <Operation
    v-if="toolOpen && tools.length"
    :tools="tools"
    :value="op"
    @change="change"
    @close="toolOpen = false"
  />
</template>
