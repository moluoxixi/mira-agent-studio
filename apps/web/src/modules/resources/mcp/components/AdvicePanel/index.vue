<script setup lang="ts">
import { ref } from 'vue'
import type { ToolAdvice } from '@mira/contracts/authoring'
import type { Capability, Service } from '@mira/contracts/mcp'
import { DraftPrompt } from '../../../authoring/ui'

defineProps<{ s: Service; c: Capability; staging?: boolean; blocked?: string }>()
const emit = defineEmits<{ running: [busy: boolean]; adopt: [value: ToolAdvice]; sample: [json: string] }>()
const advice = ref<ToolAdvice>()
</script>
<template>
  <DraftPrompt
    kind="mcp"
    :id="s.id"
    :at="s.at"
    :cap="c.id"
    :blocked="blocked || ''"
    @advice="advice = $event"
    @running="emit('running', $event)"
  />
  <div class="web-card stack small" v-if="advice">
    <label class="field"><span>业务名称</span><input maxlength="50" v-model="advice.label" /></label>
    <label class="field"
      ><span>用途</span><textarea rows="2" maxlength="240" v-model="advice.purpose" />
    </label>
    <p class="hint">模型建议 · {{ advice.cautions }}</p>
    <p class="info warn" v-if="advice.omitted?.length">
      定义外的样例字段已排除 · {{ advice.omitted.join('、') }}
    </p>
    <pre>{{ JSON.stringify(advice.sample, null, 2) }}</pre>
    <div class="row wrap">
      <Btn
        class="secondary sm"
        :why="blocked || (!advice.label.trim() || !advice.purpose.trim() ? '请完善名称和用途' : '')"
        @click="emit('adopt', advice)"
        >{{ staging ? '采用此说明' : '保存展示说明' }}</Btn
      >
      <button
        v-if="!staging"
        class="text-btn"
        @click="emit('sample', JSON.stringify(advice.sample, null, 2))"
      >
        填入测试参数
      </button>
    </div>
  </div>
</template>
<style scoped>
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 180px;
  overflow: auto;
  font:
    12px/1.65 ui-monospace,
    monospace;
  margin: 0;
  padding: 12px;
  background: #f7f7fa;
  border-radius: 9px;
}
</style>
