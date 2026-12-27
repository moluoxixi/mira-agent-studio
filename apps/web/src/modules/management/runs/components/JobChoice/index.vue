<script setup lang="ts">
import { ref } from 'vue'
import type { JobSummary } from '@mira/contracts/platform'
import { moment } from '../../../governance/public.ts'

const props = defineProps<{ items: JobSummary[]; selected?: string; why?: string | false }>()
const emit = defineEmits<{ select: [id: string] }>()
const id = ref('')
function reset() {
  id.value = ''
  emit('select', '')
}
function choose(event: Event) {
  const field = event.target as HTMLSelectElement
  const target = field.value
  // Keep the committed selection until the parent accepts the draft change.
  field.value = props.selected ?? ''
  if (!props.why && target && target !== props.selected) emit('select', target)
}
</script>

<template>
  <form class="p-row" @submit.prevent="!why && (selected || id) && emit('select', selected || id)">
    <label for="quality-job">已完成任务</label>
    <select v-if="items.length" id="quality-job" :value="selected ?? ''" @change="choose">
      <option v-if="!selected" value="">{{ why || '请选择任务' }}</option>
      <option v-else-if="!items.some((item) => item.jobId === selected)" :value="selected">
        {{ selected }}
      </option>
      <option v-for="job in items" :key="job.jobId" :value="job.jobId">
        {{ moment(job.updatedMs) }} · 版本 {{ job.version }} · 第 {{ job.round }} 轮 · {{ job.jobId }}
      </option>
    </select>
    <template v-else-if="selected">
      <output id="quality-job">{{ selected }}</output>
      <Btn class="secondary" :why="why" @click="reset">更换任务</Btn>
    </template>
    <input v-else id="quality-job" v-model.trim="id" placeholder="输入本人已完成的任务编号" required />
    <Btn type="submit" class="secondary" :why="why || (!selected && !id && '请先选择任务或填写编号。')">
      {{ selected ? '刷新任务' : '查看任务' }}
    </Btn>
  </form>
</template>
