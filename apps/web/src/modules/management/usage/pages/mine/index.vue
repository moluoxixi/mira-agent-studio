<script setup lang="ts">
import { NTable } from 'naive-ui'
import { onMounted, ref } from 'vue'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { can, principal } from '../../../../../utils/request/platform.ts'
import { moment, pendingReason } from '../../../governance/public.ts'
import { myUsage } from '../../client.ts'
import { yuan } from '../../composables/useCurrency.ts'

const { run, busy, error } = useOperation()
const usage = ref<Awaited<ReturnType<typeof myUsage>>>()
const more = ref(false)
const states: Record<string, string> = {
  held: '已预留',
  sent: '等待结算',
  settled: '已结算',
  released: '已释放',
}

async function load(append = false) {
  const owner = principal.value
  const previous = append ? (usage.value?.items ?? []) : []
  usage.value = undefined
  more.value = false
  if (!can('budget.mine')) return
  const page = await myUsage(previous.at(-1))
  if (principal.value !== owner || !can('budget.mine')) return
  more.value = page.items.length === 100
  usage.value = { totals: page.totals, items: [...previous, ...page.items] }
}
onMounted(() => run(() => load()))
</script>

<template>
  <div class="p-page" :aria-busy="busy">
    <div class="p-heading">
      <div>
        <h1>我的用量</h1>
        <p>仅统计我在当前企业发起的调用。代付调用计入次数，金额只统计本人承担的部分。</p>
      </div>
      <Btn :why="busy && pendingReason" @click="run(() => load())">刷新用量</Btn>
    </div>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <template v-if="usage">
      <section class="p-panel p-form" aria-label="我的用量汇总">
        <div>
          <p class="p-muted">调用次数</p>
          <strong>{{ usage.totals.calls }}</strong>
        </div>
        <div>
          <p class="p-muted">其中由他人代付</p>
          <strong>{{ usage.totals.covered }} 次</strong>
        </div>
        <div>
          <p class="p-muted">本人已结算（元）</p>
          <strong>{{ yuan(usage.totals.spentE8) }}</strong>
        </div>
        <div>
          <p class="p-muted">本人预留中（元）</p>
          <strong>{{ yuan(usage.totals.heldE8) }}</strong>
        </div>
      </section>
      <section class="p-panel p-stack">
        <h2>调用记录</h2>
        <div v-if="usage.items.length" class="p-table ledger">
          <NTable>
            <thead>
              <tr>
                <th>用途</th>
                <th class="money">本人实收（元）</th>
                <th>状态</th>
                <th class="money">预留上限（元）</th>
                <th>时间</th>
                <th>计费依据</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in usage.items" :key="item.reference">
                <td>{{ item.purpose }}</td>
                <td class="money" :data-label="item.covered ? '' : '本人实收'">
                  {{ item.covered ? '由他人代付' : item.actualE8 == null ? '—' : yuan(item.actualE8) }}
                </td>
                <td>{{ states[item.state] }}</td>
                <td class="money" data-label="预留上限">
                  {{ item.covered || item.maximumE8 == null ? '—' : yuan(item.maximumE8) }}
                </td>
                <td class="secondary">{{ moment(item.reservedMs) }}</td>
                <td class="secondary">
                  {{ item.covered ? '—' : '规则 ' + item.ruleRevision + ' · 价目 ' + item.priceRevision }}
                </td>
              </tr>
            </tbody>
          </NTable>
        </div>
        <p v-else class="p-muted">暂无调用记录。</p>
        <div v-if="more" class="p-actions">
          <Btn :why="busy && pendingReason" @click="run(() => load(true))">加载更早的调用</Btn>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped src="../ledger.css"></style>
<style scoped>
strong {
  display: block;
  margin-top: 4px;
  font-size: 22px;
  font-weight: 600;
}
strong,
td {
  font-variant-numeric: tabular-nums;
}
</style>
