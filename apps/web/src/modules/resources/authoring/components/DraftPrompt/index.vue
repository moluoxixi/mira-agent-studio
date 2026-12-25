<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Sparkles, Square } from '@lucide/vue'
import type { SkillProposal, ToolAdvice, ToolSpec } from '@mira/contracts/authoring'
import { requestAuthoring } from '../../api'
import { state, team } from '../../../../../composables/useSession'
const props = defineProps<{
  kind: 'skill' | 'mcp' | 'api'
  id?: string
  at?: number
  cap?: string
  source?: string
  blocked?: string
}>()
const emit = defineEmits<{
  skill: [proposal: SkillProposal]
  advice: [proposal: ToolAdvice]
  api: [proposal: ToolSpec]
  running: [busy: boolean]
}>()
const options = computed(() =>
  state.value.providers.filter((p) => p.provider === 'local' && p.ready && team.value.models.includes(p.id)),
)
const model = ref(
  options.value.find((p) => p.id === team.value.defaultModel)?.id || options.value[0]?.id || '',
)
const request = ref(''),
  running = ref(false),
  error = ref(''),
  seconds = ref(0)
const limit = computed(() => (props.kind === 'api' ? 9000 : 2400))
const prompt = computed(() => (props.kind === 'api' ? props.source || '' : request.value))
const why = computed(
  () =>
    props.blocked ||
    (!options.value.some((p) => p.id === model.value)
      ? '先在模型与连接中启用已安装的本机模型，或改用手动编辑'
      : prompt.value.length > limit.value
        ? '请缩短内容，单次最多 ' + limit.value + ' 字'
        : !prompt.value.trim() && props.kind !== 'mcp'
          ? '请先填写需求或接口说明'
          : ''),
)
let controller: AbortController | undefined
let timer = 0
function clear() {
  running.value = false
  emit('running', false)
  window.clearInterval(timer)
}
function cancel() {
  controller?.abort()
  controller = undefined
  clear()
}
watch(
  () => [team.value.id, state.value.me.id, props.kind, props.cap, props.at, props.source].join('/'),
  cancel,
)
onBeforeUnmount(cancel)
async function create() {
  if (running.value || why.value) return
  error.value = ''
  const ctl = new AbortController()
  controller = ctl
  running.value = true
  seconds.value = 0
  emit('running', true)
  const start = Date.now()
  timer = window.setInterval(() => (seconds.value = Math.floor((Date.now() - start) / 1000)), 1000)
  try {
    const result = await requestAuthoring<SkillProposal | ToolSpec | ToolAdvice>(
      {
        team: team.value.id,
        op: props.kind,
        id: props.id,
        at: props.at,
        cap: props.cap,
        model: model.value,
        request: prompt.value,
      },
      state.value.me.id,
      ctl.signal,
    )
    if (ctl.signal.aborted) return
    if ('slug' in result) emit('skill', result)
    else if ('sample' in result) emit('advice', result)
    else emit('api', result)
  } catch (e) {
    if (!ctl.signal.aborted) error.value = e instanceof Error ? e.message : '生成未完成，请重试'
  } finally {
    if (controller === ctl) {
      controller = undefined
      clear()
    }
  }
}
</script>
<template>
  <div class="author stack small">
    <label v-if="kind !== 'api'" class="field">
      <span>{{ kind === 'skill' ? '希望它怎么工作' : '补充业务场景（选填）' }}</span>
      <textarea
        v-model="request"
        :readonly="running"
        :rows="kind === 'skill' ? 4 : 2"
        :maxlength="limit"
        :placeholder="
          kind === 'skill'
            ? '例如，核对交接表中的负责人和截止时间，列出缺失项。再生成一份 CSV 模板。'
            : '例如，确认货号是否存在，只需要一组虚构的试跑参数。'
        "
      />
    </label>
    <div class="row wrap prompt-actions">
      <select class="auto" v-model="model" v-if="options.length && !running" aria-label="创建草稿的本机模型">
        <option v-for="item in options" :value="item.id" :key="item.id">{{ item.name }}</option>
      </select>
      <span class="hint grow" v-if="running" role="status">正在生成草稿 · {{ seconds }} 秒</span>
      <span class="hint grow" v-else>{{
        options.length ? '仅本机处理，生成结果需人工核对。' : '本机模型未启用，仍可手动编辑。'
      }}</span>
      <button v-if="running" class="secondary sm" @click="cancel"><Square />停止</button>
      <Btn v-else class="primary sm" :why="why" @click="create"
        ><Sparkles />{{
          kind === 'mcp' ? '生成工具建议' : kind === 'api' ? 'AI 提取接口' : '生成 Skill 草稿'
        }}</Btn
      >
    </div>
    <p v-if="error" class="info warn" role="alert">{{ error }}</p>
  </div>
</template>
<style scoped>
.author {
  border-radius: 12px;
  border: 1px solid #dfdcf7;
  padding: 15px;
  background: #faf9ff;
}
.author select {
  max-width: 100%;
}
.prompt-actions .grow {
  flex: 1 1 174px;
  min-width: min(174px, 100%);
}
.prompt-actions > :last-child {
  margin-left: auto;
}
@media (max-width: 530px) {
  .prompt-actions > .grow {
    flex-basis: 100%;
    order: -1;
  }
  .prompt-actions select {
    flex: 1 1 88px;
    min-width: 104px;
  }
}
</style>
