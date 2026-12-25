<script setup lang="ts">
import { operationLabel } from '../../../../management/business/public'
import { ArrowUp, Cable, CalendarClock, FileText, Paperclip, Square, X } from '@lucide/vue'
import { computed, ref } from 'vue'
import type { ResourceFile } from '@mira/contracts/files'
import { go } from '../../../../../router/navigation'
import { state, team } from '../../../../../composables/useSession'
import { dateTime } from '../../../../../utils/time'
import { acceptFiles } from '../../../../../utils/files/extract'
import { hasOriginal } from '../../../../../utils/files/file-transfer'
import type { useDraft } from '../../composables/useDraft'

const props = defineProps<{
  draft: ReturnType<typeof useDraft>
  agent: string
  a2a: boolean
  pending?: boolean
}>()
const emit = defineEmits<{
  inspect: [file: ResourceFile]
  operation: []
  plan: []
  cancel: []
  send: []
}>()
const {
  prompt,
  config,
  replaces,
  busy,
  files,
  operation,
  schedule,
  selected,
  queryHint,
  operations,
  attachmentWhy,
  review,
  why,
  addFiles,
} = props.draft
const composer = ref<HTMLTextAreaElement>()
const upload = ref<HTMLInputElement>()
defineExpose({ focus: () => composer.value?.focus() })
function attach() {
  const input = upload.value
  if (!input?.files?.length) return
  const batch = [...input.files]
  input.value = ''
  void addFiles(batch)
}
const editing = computed(() => (busy.value ? '正在提交，完成后可修改下一条消息' : ''))
function enter(e: KeyboardEvent) {
  if (!e.shiftKey && !e.isComposing) {
    e.preventDefault()
    emit('send')
  }
}
</script>
<template>
  <div class="composer">
    <div class="row wrap files" v-if="!a2a && (files.length || schedule || review || operation)">
      <span class="pill file-choice" v-for="(f, i) in files" :key="i">
        <button :title="f.name + ' · 点击预览提取的文字'" @click="emit('inspect', f)">
          <FileText /><span class="ellipsis">{{ f.name }}</span>
        </button>
        <Btn :why="editing" :aria-label="'移除附件 ' + f.name" @click="files.splice(i, 1)"><X /></Btn>
      </span>
      <Btn :why="editing" v-if="operation && selected" class="pill accent" @click="emit('operation')">
        <Cable />{{ operationLabel(selected) }}
      </Btn>
      <Btn :why="editing" v-else-if="operation" class="pill danger-text" @click="operation = undefined">
        移除失效操作<X />
      </Btn>
      <Btn :why="editing" v-if="schedule || review" class="pill accent" @click="emit('plan')">
        <CalendarClock />{{ schedule ? dateTime(Date.parse(schedule)) : ''
        }}{{ review ? (schedule ? ' · 需审批' : '需审批') : '' }}
      </Btn>
    </div>
    <div class="info warn row wrap" v-if="replaces">
      <span class="grow">另行申请补救，原操作 {{ replaces }}。请重新选择工具并提交审批。</span
      ><Btn :why="editing" class="text-btn" @click="go('chat/' + agent + '/' + team.id)">取消关联</Btn>
    </div>
    <p v-if="queryHint && !a2a && !pending" class="hint" role="status">{{ queryHint }}</p>
    <textarea
      v-model="prompt"
      :readonly="busy"
      ref="composer"
      :placeholder="pending ? '可以准备下一条问题，待本轮结束后发送' : '输入问题，Shift + Enter 换行'"
      aria-label="对话内容"
      rows="2"
      maxlength="5000"
      @keydown.enter="enter"
    />
    <div class="row composer-bar">
      <span class="hint" v-if="a2a">A2A · 文字对话{{ review ? ' · 需审批' : '' }}</span>
      <template v-else>
        <input type="file" multiple hidden ref="upload" :accept="acceptFiles" @change="attach" />
        <Btn
          class="ico"
          :why="busy ? '提交完成后可继续添加' : attachmentWhy"
          tip="附加 PDF、Word、表格或文本"
          @click="upload?.click()"
          ><Paperclip
        /></Btn>
        <Btn class="ico" :why="busy ? '提交完成后可调整安排' : ''" tip="定时或申请审批" @click="emit('plan')"
          ><CalendarClock
        /></Btn>
        <Btn :why="editing" v-if="operations.length" class="text-btn" @click="emit('operation')">
          <Cable />{{ queryHint ? '选择查询工具' : 'MCP 操作' }}
        </Btn>
      </template>
      <span class="hint push">{{ prompt.length }} / 5000</span>
      <Btn v-if="pending" class="secondary sm" :why="busy ? '正在处理，请稍候' : ''" @click="emit('cancel')"
        ><Square />停止</Btn
      >
      <Btn
        v-else
        class="primary send-btn"
        :why="why"
        @click="emit('send')"
        :tip="review ? '提交审批' : schedule ? '定时运行' : '发送'"
        ><ArrowUp
      /></Btn>
    </div>
  </div>
  <p class="input-tip">
    {{
      files.length
        ? state.originals
          ? files.some(hasOriginal)
            ? '新上传的原件会加密保存，含隐藏内容。模型仅接收提取文字。'
            : '本轮仅复用已提取的文字，不复制原件。'
          : '文件仅发送提取的文字，过长时按问题匹配或分段节选。'
        : config?.links?.length
          ? '协作助手仅接收分工和本轮交办内容。'
          : '请核对重要信息，避免输入密码和敏感数据。'
    }}
  </p>
</template>
<style scoped>
.composer {
  border: 1px solid #dfe2eb;
  border-radius: 16px;
  box-shadow: 0 3px 16px #24284608;
  padding: 13px 14px 11px;
}
.composer:focus-within {
  border-color: #b1a4f4;
  box-shadow: 0 0 0 3px #f5f3ff;
}
.composer textarea {
  width: 100%;
  font-size: 14px;
  min-height: 54px;
  max-height: 160px;
  resize: vertical;
  padding: 0 4px;
  border: none;
  box-shadow: none;
  outline: none;
}
.composer-bar {
  gap: 7px;
  margin-top: 3px;
}
:deep(.send-btn) {
  border-radius: 11px;
  width: 35px;
  height: 35px;
  min-height: 35px;
  padding: 0;
}
:deep(.send-btn svg) {
  width: 19px;
  height: 19px;
}
.input-tip {
  font-size: 11.5px;
  text-align: center;
  color: var(--soft);
  padding-top: 9px;
}
.files {
  gap: 6px;
  padding-bottom: 8px;
}
.file-choice {
  max-width: 100%;
  min-width: 0;
}
.file-choice :deep(button) {
  gap: 4px;
  min-width: 0;
  font-size: 12px;
}
.file-choice :deep(button):hover {
  color: var(--purple);
}
.files :deep(button) {
  max-width: 220px;
}
@media (max-width: 680px) {
  .composer {
    padding: 10px;
  }
  .composer-bar {
    gap: 4px;
  }
  .composer-bar .hint {
    font-size: 10px;
  }
}

.files :deep(.btn-holder) {
  min-width: 0;
  max-width: 100%;
}
.composer-bar {
  flex-wrap: wrap;
}
</style>
