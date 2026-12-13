<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Cable } from '@lucide/vue'
import type { AgentConfig, ChatRequest } from '../../shared/types'
import type { StaffTool } from '../../shared/staff'
import { team } from '../studio'
import Modal from './Modal.vue'
const props = defineProps<{ config?: AgentConfig; tools?: StaffTool[]; value?: ChatRequest['operation'] }>()
const emit = defineEmits<{ change: [op?: ChatRequest['operation']]; close: [] }>()
const choices = computed<(StaffTool & { key: string })[]>(
  () =>
    props.tools?.map((t) => ({ ...t, key: t.service.id + '/' + t.cap.id })) ??
    (props.config?.services || []).flatMap((link) => {
      const service = team.value.services.find((s) => s.id === link.id && s.enabled)
      if (!service) return []
      return service.capabilities
        .filter((c) => c.kind === 'tool' && service.allowed.includes(c.id) && link.caps.includes(c.id))
        .map((cap) => ({ service, cap, key: service.id + '/' + cap.id }))
    }),
)
const key = ref(props.value ? props.value.service + '/' + props.value.cap : choices.value[0]?.key || '')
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
watch(key, () => {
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
        ><select v-model="key">
          <option v-for="c in choices" :value="c.key">{{ c.service.name }} · {{ c.cap.name }}</option>
        </select></label
      >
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
            ><span>{{ k }}<i v-if="mandatory(k)" class="req">*</i></span>
            <select v-if="Array.isArray(f.enum)" v-model="values[k]">
              <option v-for="v in f.enum" :value="v">{{ v }}</option>
            </select>
            <select v-else-if="f.type === 'boolean'" v-model="values[k]">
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
      ><Btn class="primary" :why="!tool ? '请先选择一项操作' : ''" @click="choose"
        ><Cable />加入本轮</Btn
      ></template
    >
  </Modal>
</template>
