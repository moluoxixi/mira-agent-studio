<script setup lang="ts">
import { computed } from 'vue'
import type { ToolSpec } from '@mira/contracts/authoring'
import type { Source } from '@mira/contracts/mcp'
const props = defineProps<{ spec: ToolSpec; origin: 'AI' | 'OpenAPI'; endpoint?: Source }>()
const emit = defineEmits<{ adopt: []; dismiss: [] }>()
const mismatch = computed(() => {
  const op = props.endpoint?.operation
  return op && (op.method !== props.spec.method || op.path !== props.spec.path)
})
const groups = computed(() => [
  { name: '请求', items: props.spec.inputs, output: false },
  { name: '返回', items: props.spec.outputs, output: true },
])
</script>
<template>
  <section class="stack small web-card proposal" aria-label="待核对的接口定义">
    <div class="row wrap">
      <h3 class="grow" role="status">{{ origin }} 提取结果</h3>
      <span class="chip">{{ spec.method === 'POST' ? '可能写入' : '只读查询' }}</span>
    </div>
    <div>
      <strong>{{ spec.name || '工具标识待填写' }}</strong>
      <p>
        <code>{{ spec.method }} {{ spec.path || '路径待填写' }}</code>
      </p>
      <p class="hint">{{ spec.description || '用途待填写' }}</p>
    </div>
    <p v-if="mismatch" class="info warn" role="alert">
      与已选连接 {{ endpoint?.name }} 的 {{ endpoint?.operation?.method }}
      {{ endpoint?.operation?.path }} 不一致。请核对文档与连接，修改后才能生成工具。
    </p>
    <div v-for="group in groups" :key="group.name" class="stack small fields">
      <strong>{{ group.name }}字段 · {{ group.items.length }}</strong>
      <p v-if="!group.items.length" class="hint">未提取到字段，请核对原文。</p>
      <div v-for="(field, i) in group.items" :key="i" class="row wrap line">
        <div class="grow">
          <code
            >{{ (group.output ? field.field : field.name) || '待填' }} →
            {{ (group.output ? field.name : field.field) || '待填' }}</code
          >
          <p v-if="field.description" class="hint">{{ field.description }}</p>
        </div>
        <span class="hint">{{ field.type }} · {{ field.required ? '必需' : '可选' }}</span>
      </div>
    </div>
    <p v-if="spec.errors" class="hint">异常处理 · {{ spec.errors }}</p>
    <p v-if="spec.evidence" class="hint">依据 · {{ spec.evidence }}</p>
    <div v-if="spec.questions.length" class="info warn">
      <strong>{{ spec.questions.length }} 项待核对</strong>
      <p v-for="(q, i) in spec.questions" :key="i">{{ q }}</p>
    </div>
    <p class="hint">采用后填入下方表单，保留所选连接。你仍可修改字段。此步不会保存、调用或授权。</p>
    <div class="row wrap">
      <button class="secondary sm" @click="emit('dismiss')">放弃此结果</button>
      <button class="primary sm push" @click="emit('adopt')">采用并编辑</button>
    </div>
  </section>
</template>
<style scoped>
.proposal {
  overflow-wrap: anywhere;
  min-width: 0;
}
.fields {
  border-top: 1px solid var(--line);
  padding-top: 10px;
}
.line .grow {
  min-width: 0;
  flex-basis: 180px;
}
.line code {
  font-size: 13px;
}
</style>
