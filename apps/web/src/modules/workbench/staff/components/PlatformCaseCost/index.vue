<script setup lang="ts">
import { computed, ref } from 'vue'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { staffCost } from '../../client.ts'
import { savings, type CaseCost } from '../../costs.ts'

const props = defineProps<{ caseId: string }>()
const { busy, error, run } = useOperation()
const data = ref<CaseCost>()
const estimate = computed(() => (data.value ? savings(data.value) : undefined))
const stages: Record<CaseCost['stage'], string> = {
  trial: '试岗事项只统计实际费用。',
  open: '事项尚未办结，后续可能产生费用。',
  manual: '事项由人工接管结案，仅列实际费用。',
  unsettled: '尚有计费依据或结算结果待核对。',
  no_baseline: '受理时尚未核准该岗人工基准。',
  missing_duration: '核验时未登记各轮人工用时。',
  measured: '请核对金额、工时与人工基准。',
}
const money = (amount: number) =>
  (amount / 1e8).toLocaleString('zh-CN', {
    style: 'currency',
    currency: 'CNY',
    minimumFractionDigits: 2,
    maximumFractionDigits: 8,
  })
function read() {
  return run(async () => {
    data.value = undefined
    data.value = await staffCost(props.caseId)
  })
}
</script>
<template>
  <section class="p-stack">
    <div class="p-actions">
      <Btn class="secondary" :why="busy && '正在核对各轮费用，请稍候'" @click="read">
        {{ data ? '刷新事项成本' : '查看事项成本' }}
      </Btn>
      <strong v-if="data">已结算 {{ money(data.amountE8) }}</strong>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="data">
      <p class="p-muted">
        {{ data.rounds }} 轮合计 · 主运行 {{ money(data.mainE8) }} · 协作 {{ money(data.collaborationE8) }} ·
        工具 {{ money(data.toolE8) }}
      </p>
      <p v-if="data.pending || data.unpriced" role="status">
        {{ data.pending }} 笔待核 · {{ data.unpriced }} 笔未定价，暂不估算节省时间。
      </p>
      <p v-else-if="estimate !== undefined">
        第 {{ data.baselineVersion }} 版基准 {{ data.durationMs! / 60000 }} 分钟， 各轮人工用时
        {{ data.reviewMs! / 60000 }} 分钟。
        <strong>估计{{ estimate < 0 ? '多用' : '节省' }} {{ Math.abs(estimate) / 60000 }} 分钟</strong>
      </p>
      <p v-else class="p-muted">{{ stages[data.stage] }}</p>
    </template>
  </section>
</template>
