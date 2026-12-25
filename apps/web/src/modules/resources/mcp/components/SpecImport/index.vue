<script setup lang="ts">
import { ref, watch } from 'vue'
import { Upload, FileCode2 } from '@lucide/vue'
import type { ToolSpec } from '@mira/contracts/authoring'
import { openApiTools } from '@mira/domain/tool-spec'
import { DraftPrompt } from '../../../authoring/ui'
import type { Source } from '@mira/contracts/mcp'
import SpecReview from '../SpecReview/index.vue'
defineProps<{ endpoint?: Source }>()
const proposal = ref<{ spec: ToolSpec; origin: 'AI' | 'OpenAPI' }>()
function review(spec: ToolSpec, origin: 'AI' | 'OpenAPI') {
  error.value = ''
  proposal.value = { spec, origin }
}
function adopt() {
  if (!proposal.value || busy.value) return
  emit('pick', proposal.value.spec)
}
const emit = defineEmits<{ pick: [spec: ToolSpec]; running: [busy: boolean] }>()
const raw = ref(''),
  options = ref<ToolSpec[]>([]),
  error = ref(''),
  busy = ref(false)
const upload = ref<HTMLInputElement>()
watch(raw, () => {
  proposal.value = undefined
  options.value = []
  error.value = ''
})
async function readFile(event: Event) {
  const node = event.currentTarget as HTMLInputElement
  const file = node.files?.[0]
  node.value = ''
  if (!file) return
  try {
    if (file.size > 1200000) throw Error('文件过大，请截取要接入的部分')
    const contents = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    if (contents.length > 300000 || contents.includes('\0')) throw Error('请提供 30 万字以内的纯文本文件')
    raw.value = contents
  } catch (e) {
    error.value =
      e instanceof TypeError ? '需要 UTF-8 编码的文本文件' : e instanceof Error ? e.message : '未能读取文件'
  }
}
function parseSpec() {
  proposal.value = undefined
  options.value = []
  error.value = ''
  try {
    options.value = openApiTools(raw.value)
    if (!options.value.length)
      error.value = '未找到 OpenAPI 3 的 GET 或 POST 接口。可用 AI 提取一项接口，或手动填写。'
  } catch (e) {
    error.value = e instanceof Error ? e.message : '请检查文档格式'
  }
}
function pending(value: boolean) {
  busy.value = value
  if (value) {
    proposal.value = undefined
    error.value = ''
  }
  emit('running', value)
}
</script>
<template>
  <div class="stack small">
    <div class="row wrap">
      <strong class="grow">粘贴或导入说明</strong>
      <input hidden type="file" accept=".json,.yaml,.yml,.md,.txt" ref="upload" @change="readFile" />
      <Btn class="text-btn" :why="busy && '请等待 AI 生成或停止'" @click="upload?.click()"
        ><Upload />读取文件</Btn
      >
    </div>
    <textarea
      rows="6"
      aria-label="原始接口文档"
      v-model="raw"
      maxlength="300000"
      :readonly="busy"
      placeholder="粘贴 OpenAPI 3（JSON 或 YAML）或接口说明。请先移除密钥与真实业务数据。"
    />
    <div class="row wrap">
      <small class="grow"
        >原文共 {{ raw.length }} 字。草稿会保留所选字段和文档依据，请在保存前核对摘录。</small
      >
      <Btn
        class="secondary sm"
        :why="busy ? '正在生成，请先停止' : !raw.trim() ? '请先导入 OpenAPI 3 文档' : ''"
        @click="parseSpec"
        ><FileCode2 />解析 OpenAPI</Btn
      >
    </div>
    <p class="info warn" v-if="error" role="alert">{{ error }}</p>
    <div v-if="options.length" class="operations stack small" aria-label="文档内接口">
      <Btn
        class="secondary option"
        v-for="option in options"
        :key="option.method + option.path"
        :why="busy && '正在生成，请等待或停止'"
        @click="review(option, 'OpenAPI')"
      >
        <strong>{{ option.method }}</strong> {{ option.path }}
        <span>{{ option.description || option.name }}</span>
      </Btn>
    </div>
    <DraftPrompt kind="api" :source="raw" @api="review($event, 'AI')" @running="pending" />
    <SpecReview
      v-if="proposal && !busy"
      :spec="proposal.spec"
      :origin="proposal.origin"
      :endpoint="endpoint"
      @dismiss="proposal = undefined"
      @adopt="adopt"
    />
  </div>
</template>
<style scoped>
textarea {
  font:
    13px/1.6 ui-monospace,
    monospace;
  resize: vertical;
}
.operations {
  max-height: 210px;
  overflow: auto;
}
.option {
  height: auto;
  justify-content: flex-start;
  white-space: normal;
  text-align: left;
  overflow-wrap: anywhere;
}
.option span {
  font-weight: 400;
  color: var(--soft);
}
</style>
