<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CirclePlay, ShieldCheck } from '@lucide/vue'
import type { Capability, Service } from '@mira/contracts/mcp'
import type { ToolAdvice } from '@mira/contracts/authoring'
import { act } from '../../../../../composables/useWorkspace'
import { admin } from '../../../../../permissions/access'
import { requestAuthoring } from '../../api'
import { attempt, show, ui } from '../../../../../composables/useUi'
import { go } from '../../../../../router/navigation'
import { team } from '../../../../../composables/useSession'
import Modal from '../../../../../components/Modal/index.vue'
import AdvicePanel from '../AdvicePanel/index.vue'
import { serviceName, sourceType, toolStatus, uses } from '../../composables/useServices'
import { useLatest } from '../../../../../composables/useLatest'
const props = defineProps<{ service: Service; cap: Capability }>()
const emit = defineEmits<{ close: []; edit: [s: Service] }>()
const s = props.service,
  c = props.cap
const args = ref('{}'),
  running = ref(false)
const result = ref<{ mode: string; result: string }>()
const error = ref('')
const servers = computed(
  () => team.value.mcpServers?.filter((g) => g.tools.some((t) => t.service === s.id)) || [],
)
const agents = computed(() => uses(s, c))
const current = computed(() => team.value.services.find((t) => t.id === s.id))
const why = computed(() =>
  current.value?.at !== s.at
    ? '服务已变化，请关闭后重新打开'
    : running.value
      ? '请等待草稿生成或停止'
      : ui.pending
        ? '正在处理，请稍候'
        : '',
)
const request = useLatest(() => [team.value.id, current.value?.at, args.value].join('/'))
const sampleMode = computed(() => s.type === 'sample' && s.enabled && s.allowed.includes(c.id) && c.readOnly)
watch(args, () => {
  result.value = undefined
  error.value = ''
})
async function validate() {
  const active = request.begin()
  result.value = undefined
  let parsed
  try {
    parsed = JSON.parse(args.value)
  } catch {
    error.value = '请输入 JSON 参数对象'
    return
  }
  const value = await attempt(() =>
    requestAuthoring<{ mode: string; result: string }>({
      op: 'validate',
      team: team.value.id,
      id: s.id,
      cap: c.id,
      at: s.at,
      args: parsed,
    }),
  )
  if (value && active()) result.value = value
}
async function adopt(advice: ToolAdvice) {
  if (why.value) return
  if (
    await act(
      {
        op: 'service.label',
        id: s.id,
        at: s.at,
        cap: c.id,
        label: advice.label,
        purpose: advice.purpose,
      },
      '已更新展示名称和用途，权限未改变',
    )
  )
    emit('close')
}
function manage() {
  emit('close')
  show('connect', { id: s.id })
}
function openAgent(a: { id: string }) {
  emit('close')
  go('chat/' + a.id + '/' + team.value.id)
}
</script>
<template>
  <Modal :title="s.labels?.[c.id]?.label || c.name" :exit="() => emit('close')" :width="710" side>
    <div class="stack detail">
      <div class="row wrap">
        <strong>{{ serviceName(s) }}</strong><span class="chip">{{ sourceType(s) }}</span
        ><span class="chip">{{ toolStatus(s, c) }}</span>
      </div>
      <div>
        <code>{{ c.name }}</code>
        <p>{{ c.desc || '来源没有提供说明' }}</p>
      </div>
      <p class="info" :class="{ warn: !c.readOnly }">
        {{
          c.readOnly
            ? '来源声明只读，仍需核对可见数据和业务权限。'
            : '可能修改业务数据，需核对业务权限、审批人和回执。'
        }}
      </p>
      <template v-if="s.api">
        <div class="row wrap">
          <code>{{ s.api.spec.method }} {{ s.api.spec.path }}</code
          ><small>定义 v{{ s.api.version }}</small>
          <button class="text-btn push" @click="emit('edit', s)">核对定义与版本</button>
        </div>
        <p class="hint">
          返回字段 · {{ s.api.spec.outputs.map((o) => o.field + ' → ' + o.name).join('、') }}
        </p>
        <p class="hint">异常处理 · {{ s.api.spec.errors }}</p>
      </template>
      <div v-if="servers.length" class="stack small">
        <h3>引用此工具的 MCP</h3>
        <div v-for="server in servers" :key="server.id" class="row wrap">
          <strong>{{ server.name }}</strong><small
            >服务 v{{ server.v }} · {{ server.enabled ? '已启用' : '已停用' }}</small
          >
          <small
            v-if="
              !server.tools.some((t) => t.service === s.id && t.cap === c.id && t.definition === c.definition)
            "
            class="danger-text"
            >引用旧版，需重新核对</small
          >
        </div>
      </div>
      <details open>
        <summary>参数定义</summary>
        <pre>{{ JSON.stringify(c.schema || {}, null, 2) }}</pre>
      </details>
      <template v-if="admin">
        <h3>AI 辅助核对</h3>
        <AdvicePanel
          :s="s"
          :c="c"
          :blocked="why"
          @running="running = $event"
          @adopt="adopt"
          @sample="args = $event"
        />
      </template>
      <div class="stack small">
        <label class="field"
          ><span>测试参数 · JSON</span><textarea class="code" v-model="args" rows="4" maxlength="12000" />
        </label>
        <p class="hint">
          {{
            sampleMode
              ? '使用内置样例数据，不连接业务系统。'
              : '只核对参数和字段映射。正式调用请通过获准的 Agent 提交，遵守业务审批。'
          }}
        </p>
        <div>
          <Btn
            class="secondary sm"
            :why="why || (!args.trim() ? '请输入 JSON 参数对象' : '')"
            @click="validate"
            ><CirclePlay />{{ sampleMode ? '试跑本地示例' : '校验并预览请求' }}</Btn
          >
        </div>
        <p v-if="error" class="info warn">{{ error }}</p>
        <template v-if="result"
          ><strong>{{ result.mode === 'sample' ? '示例返回' : '参数通过 · 未发送' }}</strong>
          <pre>{{ result.result }}</pre>
        </template>
      </div>
      <h3>引用此工具的 Agent · {{ agents.length }}</h3>
      <p class="hint" v-if="!agents.length">尚未绑定。启用并授权后，在 Agent 中勾选具体工具。</p>
      <div class="row wrap" v-for="a in agents" :key="a.id">
        <strong class="grow">{{ a.name }}</strong><small>{{
          [a.active ? '线上' : '', a.draft ? '草稿' : '', a.pilot ? '试点' : ''].filter(Boolean).join('、')
        }}</small>
        <button class="text-btn" v-if="a.active" @click="openAgent(a)">进入工作台</button>
      </div>
    </div>
    <template #footer>
      <button class="secondary" @click="emit('close')">关闭</button>
      <Btn class="primary" v-if="admin" :why="why" @click="manage"><ShieldCheck />管理授权</Btn>
    </template>
  </Modal>
</template>
<style scoped>
.detail {
  gap: 16px;
  overflow-wrap: anywhere;
}
.detail h3 {
  margin: 8px 0 0;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
pre,
.code {
  font:
    12px/1.65 ui-monospace,
    monospace;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: #f7f7fa;
  max-height: 220px;
  overflow: auto;
  padding: 12px 14px;
  border-radius: 9px;
  margin: 8px 0 0;
}
</style>
