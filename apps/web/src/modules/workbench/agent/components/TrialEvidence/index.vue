<script setup lang="ts">
import { computed } from 'vue'
import type { TrialResult } from '@mira/contracts/agent-studio'
import type { TrialCheck } from '@mira/contracts/trial-check'
import { checkRows, reportMessage, trialRows } from '../../checks'

const props = defineProps<{ check: TrialCheck; result?: TrialResult; preview?: boolean }>()
const rows = computed(() => checkRows(props.check))
const binding = computed(() => props.check.binding)
const report = computed(() => props.result?.report)
const actual = computed(() => trialRows(props.result?.answer))
const records = computed(() => props.check.pages.reduce((sum, p) => sum + p.rows.length, 0))
function utc(time: number) {
  const value = new Date(time)
  return Number.isFinite(value.valueOf())
    ? value.toISOString().replace('T', ' ').replace('.000Z', ' UTC')
    : time + ' 毫秒'
}
</script>
<template>
  <section class="p-stack evidence" aria-label="隔离补货核验">
    <div class="p-between">
      <strong>补货核验 · 合成数据</strong>
      <span class="p-badge">只读库存 · 仅试投递</span>
    </div>
    <p>
      试跑分计划和明细两步，共两次模型调用，按实际用量计费。只投到试验收件箱，禁止下单、生产写入和真实收件。
    </p>
    <p>按门店和商品分别计算，目标量减可用量、再减已确认在途量，最低为零。数量未知时应追问。</p>
    <p>
      <code>{{ binding.serviceId }}</code> v{{ binding.version }} / <code>{{ binding.name }}</code> v{{
        binding.toolVersion
      }}
    </p>
    <details :open="preview">
      <summary>
        核对预期 · {{ check.pages.length }} 页 · {{ records }} 条库存记录 · {{ rows.length }} 项判据
      </summary>
      <div class="p-stack specifics">
        <p>从 {{ utc(check.fromMs) }}（含）到 {{ utc(check.toMs) }}（不含），退货记负数。</p>
        <small
          >定义摘要 <code>{{ binding.definitionDigest }}</code></small
        >
        <div class="p-grid">
          <article v-for="(row, index) in rows" :key="index" class="expected">
            <strong
              >{{ row.store }} / {{ row.sku }} ·
              {{ row.suggest === null ? '需核实缺项' : '建议补货 ' + row.suggest + ' ' + row.unit }}</strong
            >
            <p>
              目标 {{ row.target }} · 可用 {{ row.available ?? '待核' }} · 在途
              {{ row.inbound ?? '待确认' }} · 净销量 {{ row.netSales ?? '待核' }}
            </p>
          </article>
        </div>
        <details>
          <summary>展开合成页及交易明细</summary>
          <pre>{{ JSON.stringify(check, null, 2) }}</pre>
        </details>
      </div>
    </details>
    <div v-if="report" class="p-stack actual" role="status">
      <strong>实际核验 · 策略修订 {{ report.policyRevision }}</strong>
      <div class="p-row">
        <span>请求 {{ report.requests }} 次</span><span>读到 {{ report.pages }} 页</span>
        <span>{{ report.rows }} 条记录</span><span>试投递 {{ report.deliveries }} 次</span
        ><span>生产写入 {{ report.writes }} 次</span>
      </div>
      <p v-for="issue in report.issues" :key="issue" class="p-error">{{ reportMessage(issue) }}</p>
      <div v-if="actual.length" class="p-grid">
        <article v-for="(row, index) in actual" :key="index" class="expected">
          <strong
            >{{ row.store }} / {{ row.sku }} ·
            {{ row.suggest === null ? '待追问' : '实得建议 ' + row.suggest + ' ' + row.unit }}</strong
          >
          <p>净销量 {{ row.netSales }} · 库存记录 {{ row.recordId }}</p>
        </article>
      </div>
      <p v-else-if="result?.answer">{{ result.answer }}</p>
      <p v-if="report.issues.length" class="p-muted">请核对原稿、授权与保留题，修正后按当前修订重新试跑。</p>
      <small
        >题号 <code>{{ report.sampleId }}</code> · 试跑编号 <code>{{ report.traceId }}</code></small
      >
    </div>
  </section>
</template>
<style scoped>
.evidence {
  padding: 14px;
  background: var(--surface-soft, #f5f8fc);
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow-wrap: anywhere;
  min-width: 0;
}
.specifics,
.actual {
  padding-top: 12px;
}
.actual {
  border-top: 1px solid var(--line);
}
.expected {
  min-width: 0;
  padding: 10px;
  border-left: 3px solid var(--accent);
}
.expected p {
  margin-top: 5px;
}
pre {
  white-space: pre-wrap;
  overflow: auto;
  max-height: 250px;
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
}
</style>
