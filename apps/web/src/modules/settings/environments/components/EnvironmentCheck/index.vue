<script setup lang="ts">
import { computed, ref, onBeforeUnmount } from 'vue'
import { CirclePlay, Square } from '@lucide/vue'
import type { Environment } from '@mira/contracts/execution'
import { sandboxNames, harnessNames } from '@mira/domain/execution'
import Modal from '../../../../../components/Modal/index.vue'
import { requestEnvironments } from '../../api'
import { team, state } from '../../../../../composables/useSession'
import { dateTime } from '../../../../../utils/time'
const props = defineProps<{ env: Environment }>()
const emit = defineEmits<{ close: [] }>()
const choices = computed(() =>
  state.value.providers.filter((m) => m.provider === 'local' && m.ready && team.value.models.includes(m.id)),
)
const sample = computed(() =>
  team.value.services.find(
    (s) =>
      s.enabled &&
      s.type === 'sample' &&
      s.capabilities.some(
        (c) => c.name === 'lookup_product' && c.kind === 'tool' && c.readOnly && s.allowed.includes(c.id),
      ),
  ),
)
const model = ref(choices.value[0]?.id || ''),
  tool = ref(false),
  seconds = ref(0),
  error = ref('')
const result = ref<{ revision: number; chunks: number; tool?: string; at: number; ms: number; run: string }>()
const busy = ref(false)
let ctl: AbortController | undefined
let timer = 0
function cancel() {
  ctl?.abort()
  ctl = undefined
  window.clearInterval(timer)
  busy.value = false
}
onBeforeUnmount(cancel)
function exit() {
  cancel()
  emit('close')
}
async function check() {
  if (busy.value) return
  busy.value = true
  seconds.value = 0
  error.value = ''
  result.value = undefined
  const at = Date.now()
  const active = new AbortController()
  ctl = active
  timer = window.setInterval(() => (seconds.value = Math.round((Date.now() - at) / 1000)), 1000)
  try {
    const next = await requestEnvironments<NonNullable<typeof result.value>>(
      {
        team: team.value.id,
        id: props.env.id,
        revision: props.env.revision,
        op: 'check',
        model: model.value,
        sample: tool.value ? sample.value?.id : undefined,
      },
      state.value.me.id,
      active.signal,
    )
    if (ctl === active) result.value = next
  } catch (e) {
    if (ctl === active) error.value = e instanceof Error ? e.message : '联验未完成，请查看运行记录'
  } finally {
    if (ctl === active) cancel()
  }
}
</script>
<template>
  <Modal title="本机模型联验" :exit="exit" :width="540">
    <div class="stack">
      <div>
        <h3>{{ env.name }} · v{{ env.revision }}</h3>
        <p>{{ env.sandbox ? sandboxNames[env.sandbox] : '已配置沙箱' }} · {{ harnessNames[env.engine] }}</p>
      </div>
      <template v-if="!busy && !result">
        <label v-if="choices.length" class="field"
          ><span>本机模型</span
          ><select v-model="model">
            <option v-for="m in choices" :key="m.id" :value="m.id">{{ m.name }}</option>
          </select></label
        >
        <p class="info warn" v-else>请先在「模型与连接」中启用已安装的本机模型。</p>
        <label class="web-check" v-if="sample && env.allowTools"
          ><input type="checkbox" v-model="tool" />同时联验只读 MCP 商品示例（A01）</label
        >
        <p v-else class="hint">
          {{
            env.allowTools ? '当前没有可用的只读商品示例。' : '此环境未开启工具调用。'
          }}本次仅检查模型与沙箱。
        </p>
        <p>用随机编号验证实际推理，计入团队用量。不会查询团队文档或连接业务系统。</p>
      </template>
      <p v-if="busy" role="status">正在等待工作区、模型输出与回收确认 · {{ seconds }} 秒</p>
      <p v-if="error" class="info warn" role="alert">{{ error }}</p>
      <div v-if="result" class="stack small" role="status">
        <strong>联验通过 · {{ (result.ms / 1000).toFixed(1) }} 秒</strong>
        <p>{{ dateTime(result.at) }} · {{ choices.find((m) => m.id === model)?.name || model }}</p>
        <p>已验证隔离策略、校验编号、Harness 回传和工作区回收。共收到 {{ result.chunks }} 个模型输出片段。</p>
        <p v-if="result.tool">本地 MCP 示例 {{ result.tool }} 返回匹配的货号。</p>
        <p class="hint">业务工具和外部服务需通过对应的 Agent 单独联验。</p>
      </div>
    </div>
    <template #footer>
      <button class="secondary" @click="exit">{{ busy ? '停止并关闭' : '关闭' }}</button>
      <button v-if="busy" class="secondary" @click="cancel"><Square />停止联验</button>
      <Btn v-else-if="!result" class="primary" :why="!model && '请先启用团队本机模型'" @click="check"
        ><CirclePlay />开始联验</Btn
      >
      <button v-else class="primary" @click="result = undefined">再次联验</button>
    </template>
  </Modal>
</template>
