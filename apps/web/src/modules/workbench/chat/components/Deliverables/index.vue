<script setup lang="ts">
import { FileText } from '@lucide/vue'
import { type WorkItem } from '@mira/domain/web'
import { dateTime } from '../../../../../utils/time'
import { tableData } from '../../../../../utils/files/download'
import Empty from '../../../../../components/Empty/index.vue'

defineProps<{ results: WorkItem[] }>()
const emit = defineEmits<{ save: [item: WorkItem, format?: string] }>()
</script>
<template>
  <Empty v-if="!results.length" title="还没有交付物" detail="每轮完成后的回答都会保存在这里。" />
  <div class="stack" v-else>
    <div class="row wrap" v-for="j in results" :key="j.id">
      <span class="icon-sq"><FileText /></span>
      <div class="grow">
        <strong class="ellipsis">{{ j.text }}</strong>
        <div class="hint">{{ dateTime(j.updated) }}</div>
      </div>
      <Btn class="secondary sm" :why="j.answerDenied" @click="emit('save', j)">MD</Btn>
      <Btn class="secondary sm" :why="j.answerDenied" @click="emit('save', j, 'txt')">TXT</Btn>
      <Btn
        v-if="tableData(j.answer).length"
        class="secondary sm"
        :why="j.answerDenied"
        @click="emit('save', j, 'csv')"
        >CSV</Btn
      >
      <Btn
        v-if="tableData(j.answer).length"
        class="secondary sm"
        :why="j.answerDenied"
        @click="emit('save', j, 'xlsx')"
        >XLSX</Btn
      >
    </div>
  </div>
</template>
