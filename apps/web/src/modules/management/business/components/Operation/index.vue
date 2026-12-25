<script setup lang="ts">
import { operationChoices, operationLabel } from '../../operation-choices'
import { inputLabel } from '../../receipt-fields'
import { computed, ref, watch } from 'vue'
import { Cable } from '@lucide/vue'
import type { AgentConfig } from '@mira/contracts/agents'
import type { ChatRequest } from '@mira/contracts/sessions'
import type { StaffTool } from '@mira/contracts/staff'
import { team } from '../../../../../composables/useSession'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{ config?: AgentConfig; tools?: StaffTool[]; value?: ChatRequest['operation'] }>()
const emit = defineEmits<{ change: [op?: ChatRequest['operation']]; close: [] }>()
const choices = computed<(StaffTool & { key: string })[]>(() =>
  (props.tools ?? operationChoices(props.config, team.value.services, team.value.mcpServers)).map((t) => ({
    ...t,
    key: t.service.id + '/' + t.cap.id,
  })),
)
const initial = props.value ? props.value.service + '/' + props.value.cap : ''
const single = choices.value.length === 1 ? choices.value[0] : undefined
const key = ref(
  initial ? choices.value.find((c) => c.key === initial)?.key || '' : single?.cap.readOnly ? single.key : '',
)
const tool = computed(() => choices.value.find((c) => c.key === key.value))
const fields = computed(() => Object.entries(tool.value?.cap.schema?.properties || {}) as [string, any][])
const simple = computed(
  () =>
    fields.value.length <= 10 &&
    fields.value.every(
      ([k, v]) =>
        ['string', 'number', 'integer', 'boolean'].includes(v?.type) &&
        !(k in Object.prototype) &&
        k !== 'prototype',
    ),
)
const values = ref<Record<string, unknown>>(props.value?.args ? { ...props.value.args } : {})
const json = ref(JSON.stringify(props.value?.args || {}, null, 2))
const error = ref('')
const selectionChanged = ref(!!initial && !key.value)
const why = computed(() =>
  !choices.value.length ? '没有可用操作，请核对工具授权后重新打开' : !tool.value ? '请先选择一项操作' : '',
)
watch(
  () => [tool.value?.key, tool.value?.cap.definition] as const,
  ([id, def], [previous, old]) => {
    if (previous && key.value === previous && (!id || old !== def)) {
      selectionChanged.value = true
      key.value = ''
    }
  },
)
watch(key, () => {
  if (key.value) selectionChanged.value = false
  values.value = {}
  json.value = '{}'
  error.value = ''
})
const mandatory = (k: string) =>
  Array.isArray(tool.value?.cap.schema?.required) && tool.value.cap.schema.required.includes(k)
function choose() {
  if (!tool.value) return
  try {
    const args: Record<string, unknown> = simple.value ? {} : JSON.parse(json.value)
    if (!args || Array.isArray(args) || typeof args !== 'object') throw Error('请填写 JSON 对象')
    if (simple.value)
      for (const [k, f] of fields.value) {
        const v = Object.hasOwn(values.value, k) ? values.value[k] : undefined
        if (v === undefined || v === '') {
          if (mandatory(k)) throw Error('请填写 ' + k)
          continue
        }
        if (f.type === 'number' || f.type === 'integer') {
          if (!Number.isFinite(Number(v)) || (f.type === 'integer' && !Number.isInteger(Number(v))))
            throw Error('请检查 ' + k + ' 的数值')
          args[k] = Number(v)
        } else args[k] = v
      }
    emit('change', { service: tool.value.service.id, cap: tool.value.cap.id, args })
  } catch (e) {
    error.value = (e as Error).message
  }
}
</script>
<template>
  <Modal title="本轮 MCP 操作" :exit="() => emit('close')">
    <div class="stack">
      <label class="field"
        ><span>已授权操作</span
        ><select v-model="key" :title="tool && tool.service.name + ' · ' + operationLabel(tool)">
          <option value="">{{ choices.length ? '请选择要调用的操作' : '暂无可用操作' }}</option>
          <option v-for="c in choices" :key="c.key" :value="c.key">
            {{ c.service.name }} · {{ operationLabel(c) }}
          </option>
        </select></label
      >
      <p v-if="selectionChanged" class="info warn" role="status">
        原工具不可用或定义已更新，请重新选择并核对参数。
      </p>
      <template v-if="tool">
        <p class="info">
          {{ tool.cap.desc || '未提供操作说明'
          }}<template
            v-if="tool.service.approval || ('type' in tool.service && tool.service.type === 'http')"
          >
            · 执行前需要审批</template
          >
        </p>
        <p class="hint" v-if="tool.limit">岗位授权范围 · {{ tool.limit }}</p>
        <template v-if="simple"
          ><label class="field" v-for="[k, f] of fields" :key="k"
            ><span>{{ inputLabel(k) }}<i v-if="mandatory(k)" class="req">*</i></span>
            <select v-if="Array.isArray(f.enum)" v-model="values[k]">
              <option :value="undefined">{{ mandatory(k) ? '请选择' : '不填写' }}</option>
              <option v-for="v in f.enum" :key="String(v)" :value="v">{{ v }}</option>
            </select>
            <select v-else-if="f.type === 'boolean'" v-model="values[k]">
              <option :value="undefined">{{ mandatory(k) ? '请选择' : '不填写' }}</option>
              <option :value="true">是</option>
              <option :value="false">否</option>
            </select>
            <input
              v-else
              :type="f.type === 'string' ? 'text' : 'number'"
              :placeholder="f.description || k"
              maxlength="1200"
              v-model="values[k]"
            />
            <small v-if="f.description" class="hint">{{ f.description }}</small>
          </label></template
        >
        <template v-else>
          <pre class="preview-text">{{ JSON.stringify(tool.cap.schema, null, 2) }}</pre>
          <label class="field"
            ><span>JSON 参数</span><textarea rows="6" v-model="json" maxlength="12000" /></label
        ></template>
        <p class="hint">发送前会再次确认操作。需要审批时，审批人可查看本次参数。请勿填写密码或密钥。</p>
        <p class="danger-text" v-if="error">{{ error }}</p>
      </template>
    </div>
    <template #footer
      ><button v-if="value" class="text-btn danger-text" @click="emit('change')">移除操作</button
      ><button class="secondary" @click="emit('close')">取消</button
      ><Btn class="primary" :why="why" @click="choose"><Cable />加入本轮</Btn></template
    >
  </Modal>
</template>
