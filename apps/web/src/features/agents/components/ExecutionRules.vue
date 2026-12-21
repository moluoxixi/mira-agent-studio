<script setup lang="ts">
import { computed } from 'vue'
import type { AgentConfig } from '@mira/contracts/agents'
const { config } = defineProps<{ config: AgentConfig }>()
const planning = computed({
  get: () => config.execution === 'auto' || config.execution === 'flow',
  set: (enabled: boolean) => change(enabled ? 'auto' : 'answer'),
})
const inOrder = computed({
  get: () => config.execution === 'flow',
  set: (enabled: boolean) => change(enabled ? 'flow' : 'auto'),
})
function setLookup(event: Event) {
  if ((event.target as HTMLInputElement).checked) config.requireLookup = true
  else delete config.requireLookup
}
function change(value: NonNullable<AgentConfig['execution']>) {
  if (value !== 'flow' && config.links?.some((l) => l.review)) {
    if (!confirm('切换后将取消草稿中的逐项协作复核。已发布版本不受影响。确认切换？')) return
    for (const link of config.links) delete link.review
  }
  config.execution = value
}
</script>
<template>
  <details :open="planning || config.requireLookup || undefined" class="rules">
    <summary>调用与复核规则</summary>
    <div class="stack small">
      <label class="row">
        <input type="checkbox" :checked="!!config.requireLookup" @change="setLookup" />必须有查询结果才能回答
      </label>
      <p v-if="config.requireLookup" class="hint">
        本轮须由此 Agent 命中知识库或取得已绑定的只读 MCP 工具结果。历史回答、附件和协作意见不能替代查询。此
        Agent 在查询前不会调用写入工具。请核对答案与资料是否相符。
      </p>
      <label class="row"
        ><input type="checkbox" v-model="planning" />允许 Agent 按任务选择能力，分步完成</label
      >
      <p v-if="!planning" class="hint">
        每次读取已选资料并依次咨询协作者。涉及业务操作时，由使用者选择工具并确认参数。
      </p>
      <template v-else>
        <p class="hint">只能从已勾选的能力中选择。运行环境和审批规则继续生效。试跑不执行真实业务操作。</p>
        <label class="row"
          ><input type="checkbox" v-model="inOrder" />先依次完成协作与资料读取，再处理其余步骤</label
        >
        <p v-if="inOrder" class="hint">可在下方为每位协作者指定是否需要另一人复核。</p>
      </template>
    </div>
  </details>
</template>
<style scoped>
.rules summary {
  cursor: pointer;
  font-weight: 550;
  line-height: 1.7;
}
.rules[open] summary {
  margin-bottom: 10px;
}
</style>
