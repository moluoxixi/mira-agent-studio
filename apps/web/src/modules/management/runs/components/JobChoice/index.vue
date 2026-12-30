<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { ref } from 'vue'
import type { JobSummary } from '@mira/contracts/platform'
import { moment } from '../../../governance/public.ts'

const props = defineProps<{
  items: JobSummary[]
  titles: Map<string, string>
  selected?: string
  question?: string
  why?: string | false
}>()
const emit = defineEmits<{ select: [id: string] }>()
const id = ref('')
function jobLabel(item: JobSummary) {
  const name = props.titles.get(item.basisId) ?? item.agentId
  const text = item.jobId === props.selected && props.question?.trim().replace(/\s+/g, ' ')
  const summary = text ? ' · ' + (text.length > 40 ? text.slice(0, 40) + '…' : text) : ''
  return (
    name +
    summary +
    ' · ' +
    moment(item.updatedMs) +
    ' · 版本 ' +
    item.version +
    ' · 第 ' +
    item.round +
    ' 轮 · ' +
    item.jobId
  )
}
function reset() {
  id.value = ''
  emit('select', '')
}
function choose(target: string) {
  if (!props.why && target && target !== props.selected) emit('select', target)
}
</script>

<template>
  <form class="p-row" @submit.prevent="!why && (selected || id) && emit('select', selected || id)">
    <label for="quality-job">已完成任务</label>
    <BaseSelect
      v-if="items.length"
      id="quality-job"
      :value="selected ?? ''"
      @update:value="choose"
      :why="why"
      :options="[
        ...(!selected ? [{ value: '', label: why || '请选择任务' }] : []),
        ...(selected && !items.some((item) => item.jobId === selected)
          ? [{ value: selected, label: selected }]
          : []),
        ...items.map((job) => ({ value: job.jobId, label: jobLabel(job) })),
      ]"
    />
    <template v-else-if="selected">
      <output id="quality-job">{{ selected }}</output>
      <Btn :why="why" @click="reset">更换任务</Btn>
    </template>
    <TrimInput
      v-else
      v-model="id"
      placeholder="输入本人已完成的任务编号"
      :input-props="{ id: 'quality-job', required: true }"
    />
    <Btn attr-type="submit" :why="why || (!selected && !id && '请先选择任务或填写编号。')">
      {{ selected ? '刷新任务' : '查看任务' }}
    </Btn>
  </form>
</template>
