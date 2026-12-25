<script setup lang="ts">
import { computed } from 'vue'
import { Cable } from '@lucide/vue'
import type { AgentConfig } from '@mira/contracts/agents'
import { bindingState, choiceIssue, setChoice, type McpChoice } from '@mira/domain/mcp-bindings'
import { team } from '../../../../../composables/useSession'
const props = defineProps<{
  title: string
  subtitle?: string
  config: AgentConfig
  tools: McpChoice[]
  filtered?: boolean
}>()
const rows = computed(() =>
  props.tools.map((option) => {
    const { s, c } = option
    return {
      option,
      s,
      c,
      reason: choiceIssue(team.value, props.config, option),
      state: bindingState(props.config, option),
      label: s.labels?.[c.id],
    }
  }),
)
const chosen = computed(() => rows.value.filter((r) => r.state === 'checked' || r.state === 'stale'))
const bulk = computed(() =>
  rows.value.filter((r) => !r.reason && r.state !== 'stale' && (r.c.readOnly || r.c.kind === 'resource')),
)
const all = computed(() => bulk.value.length > 0 && bulk.value.every((r) => r.state === 'checked'))
const partial = computed(() => !all.value && bulk.value.some((r) => r.state === 'checked'))
function selectAll() {
  const value = !all.value
  for (const r of bulk.value) setChoice(props.config, r.option, value)
}
</script>
<template>
  <section class="service" :class="{ selected: chosen.length }">
    <header class="row wrap">
      <Cable class="purple" :size="18" />
      <div class="grow">
        <strong>{{ title }}</strong><small v-if="subtitle"> · {{ subtitle }}</small>
      </div>
      <small>{{ chosen.length }} / {{ tools.length }} 已选</small>
      <label v-if="bulk.length" class="web-check"
        ><input
          type="checkbox"
          :aria-label="title + ' · ' + (filtered ? '选中匹配的只读项' : '选择只读项')"
          :checked="all"
          :indeterminate="partial"
          @change="selectAll"
        />{{ filtered ? '选中匹配的只读项' : '选择只读项' }}</label
      >
    </header>
    <component
      :is="reason && state !== 'checked' && state !== 'stale' ? 'div' : 'label'"
      class="option row"
      v-for="{ option, c, s, state, reason, label } in rows"
      :key="s.id + '/' + c.id"
    >
      <input
        v-if="!reason || state === 'checked' || state === 'stale'"
        type="checkbox"
        :aria-label="title + ' · ' + c.name"
        :checked="state === 'checked' || state === 'stale'"
        @change="setChoice(config, option, state === 'free')"
      />
      <div class="grow">
        <span>{{ label?.label || c.name }}</span><small v-if="label"> · {{ c.name }}</small>
        <p class="hint" v-if="label?.purpose || c.desc">{{ label?.purpose || c.desc }}</p>
        <p v-if="state === 'stale'" class="danger-text hint">版本已失效，取消后可重新选取。</p>
        <p v-else-if="reason" class="hint">{{ reason }}</p>
      </div>
      <Btn class="secondary sm" v-if="reason && state !== 'checked' && state !== 'stale'" :why="reason"
        >暂不可选</Btn
      >
      <span v-else class="chip" :class="{ 'danger-text': c.kind === 'tool' && !c.readOnly }">{{
        c.kind === 'resource' ? '只读资源' : c.readOnly ? '只读' : '可能写入'
      }}</span>
    </component>
  </section>
</template>
<style scoped>
.service {
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow-wrap: anywhere;
}
.service.selected {
  border-color: #c5bcf9;
}
.service header {
  padding: 13px 16px;
  background: #f8f9fc;
  border-radius: 12px 12px 0 0;
}
.service.selected header {
  background: var(--lav);
}
label {
  cursor: pointer;
}
.option {
  padding: 13px 16px;
  border-top: 1px solid var(--line);
  gap: 14px;
}
label.option:hover {
  background: #fbfbfd;
}
.option > input {
  flex: none;
}
.option .grow {
  min-width: 0;
}
.web-check {
  font-size: 13px;
}
.chip {
  flex: none;
}
</style>
