<script setup lang="ts">
import { ref, computed } from 'vue'
import { Activity, Coins, Timer, ShieldCheck, ChartNoAxesColumn } from '@lucide/vue'
import {
  type Drill,
  type Report,
  type Group,
  breakdowns,
  showNumber as fmt,
  ratio,
  rateNames,
  yuan,
} from '@mira/domain/billing'
import { go } from '../../../../../router/navigation'
import Empty from '../../../../../components/Empty/index.vue'
const props = defineProps<{ data: Report; drill: Drill }>()
const metric = ref<'calls' | 'tokens' | 'cost' | 'runs'>('cost')
const mode = ref<keyof typeof breakdowns>('agents')
const metrics = { calls: '模型调用', tokens: 'Token', cost: '费用', runs: '运行' }
const keys = {
  agents: 'agent',
  models: 'model',
  members: 'user',
  employees: 'employee',
  cases: 'staffCase',
  roots: 'root',
} as const
const t = computed(() => props.data.totals)
const maximum = computed(() => Math.max(...props.data.days.map((g) => g[metric.value]), 1e-8))
const success = (g: Group) => ({ pass: g.completed, total: g.completed + g.errors + g.stopped })
const amount = (g: Group) => (!g.cost && (g.unpriced || g.pending) ? '尚未计价' : yuan(g.cost))
</script>
<template>
  <div class="web-metrics">
    <div class="web-card">
      <span><ShieldCheck />业务任务</span><b>{{ fmt(t.tasks) }}</b>
      <p class="hint">已办成 {{ t.doneTasks }} 件</p>
    </div>
    <div class="web-card">
      <span><Activity />运行次数</span><b>{{ fmt(t.runs) }}</b>
      <p class="hint">当前并发 {{ data.running }} · 等待 {{ t.waiting }}</p>
    </div>
    <div class="web-card">
      <span><ChartNoAxesColumn />模型调用</span><b>{{ fmt(t.calls) }}</b>
      <p class="hint">近 60 秒 {{ data.minute }} 次</p>
    </div>
    <div class="web-card">
      <span><Activity />Token 用量</span><b>{{ fmt(t.tokens) }}</b>
      <p class="hint">输入 {{ fmt(t.input) }} · 输出 {{ fmt(t.output) }}</p>
    </div>
    <div class="web-card">
      <span><Coins />已计费用</span><b>{{ amount(t) }}</b>
      <p class="hint">外部 {{ t.external }} 次 · 估算 {{ t.estimated }} 笔</p>
    </div>
    <div class="web-card">
      <span><Timer />P95 耗时</span
      ><b>{{ data.rates.runs.total ? fmt(data.p95 / 1000) + ' 秒' : '暂无数据' }}</b>
      <p class="hint">平均 {{ fmt(data.mean / 1000) }} 秒</p>
    </div>
  </div>
  <section class="web-card stack">
    <h3>完成情况</h3>
    <div class="score-grid">
      <div v-for="(label, k) in rateNames" :key="k">
        <span>{{ label }}</span><strong>{{ ratio(data.rates[k]) }}</strong
        ><small>{{ data.rates[k].pass }} / {{ data.rates[k].total }}</small>
      </div>
    </div>
    <p class="hint">
      根任务按发起时间去重。运行按结束时间计算，排队、等待与暂停另列。模型成功率只统计已有结果的请求。人工验收按事项的最终结论统计。
    </p>
    <div class="row wrap">
      <span
        >已核验准确率 {{ ratio(data.quality.accuracy) }}（{{ data.quality.accuracy.pass }} /
        {{ data.quality.accuracy.total }}）</span
      ><span
        >核验覆盖率 {{ ratio(data.quality.coverage) }}（{{ data.quality.coverage.pass }} /
        {{ data.quality.coverage.total }}）</span
      ><button class="text-btn push" @click="go('quality')">查看回答质量</button>
    </div>
  </section>
  <section class="web-card stack">
    <div class="row wrap">
      <h3 class="grow">每日趋势</h3>
      <select class="auto" v-model="metric" aria-label="趋势指标">
        <option v-for="(name, k) in metrics" :value="k">{{ name }}</option>
      </select>
    </div>
    <div class="bars" role="figure" :aria-label="metrics[metric] + '每日趋势'">
      <div
        v-for="d in data.days"
        :key="d.id"
        tabindex="0"
        class="column"
        :title="d.name + ' · ' + (metric === 'cost' ? amount(d) : fmt(d[metric]))"
      >
        <div>
          <span>{{ metric === 'cost' ? amount(d) : fmt(d[metric]) }}</span><i
            :style="{ height: (d[metric] ? Math.max(2, (100 * d[metric]) / maximum) : 0) + '%' }"
          ></i>
        </div>
        <small>{{ d.name }}</small>
      </div>
    </div>
    <p class="hint" v-if="t.legacy">
      含 {{ t.legacy }} 次旧运行，可核实 {{ t.legacyCalls }} 次调用汇总。旧记录缺少逐笔时间与结果，不参与近 60
      秒和调用成功率。
    </p>
  </section>
  <section class="web-card stack">
    <div class="row wrap">
      <h3 class="grow">费用排行</h3>
      <div class="tabs slim">
        <button v-for="(label, k) in breakdowns" :class="{ active: mode === k }" @click="mode = k">
          {{ label }}
        </button>
      </div>
    </div>
    <div class="bill-scroll" v-if="data[mode].length">
      <table>
        <thead>
          <tr>
            <th>{{ breakdowns[mode] }}</th>
            <th>根任务</th>
            <th>运行</th>
            <th>运行成功率</th>
            <th>模型调用</th>
            <th>输入 / 输出</th>
            <th>未计价</th>
            <th>已计费用</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in data[mode]" :key="r.id">
            <td>
              <button class="text-btn" @click="drill(keys[mode], r.id)">{{ r.name }}</button>
            </td>
            <td>{{ r.tasks }}</td>
            <td>{{ r.runs }}</td>
            <td>{{ ratio(success(r)) }}（{{ r.completed }} / {{ success(r).total }}）</td>
            <td>{{ r.calls }}</td>
            <td>{{ fmt(r.input) }} / {{ fmt(r.output) }}</td>
            <td>{{ r.unpriced }}</td>
            <td>{{ amount(r) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <Empty v-else title="本期暂无明细" detail="调整筛选条件，或完成一次调用后刷新统计。" />
    <p v-if="data.restricted.calls || data.restricted.external" class="hint">
      按权限仅汇总的费用 {{ amount(data.restricted) }} 已包含在合计中，不列入个人排行和逐笔导出。
    </p>
  </section>
</template>
<style scoped>
.score-grid {
  display: grid;
  gap: 14px;
  grid-template-columns: repeat(auto-fit, minmax(min(138px, 100%), 1fr));
}
.score-grid > div {
  display: grid;
  gap: 6px;
  font-size: 13px;
}
.score-grid strong {
  font-size: 20px;
  font-variant-numeric: tabular-nums;
}
.bars {
  display: flex;
  gap: 10px;
  overflow: auto;
  padding-top: 25px;
}
.column {
  flex: 1;
  min-width: 67px;
  text-align: center;
  color: var(--soft);
  font-size: 12px;
}
.column > div {
  height: 135px;
  display: flex;
  align-items: center;
  justify-content: end;
  flex-direction: column;
  border-bottom: 1px solid var(--line);
  background: repeating-linear-gradient(to top, #f0f1f6 0px, #f0f1f6 1px, transparent 1px, transparent 45px);
}
.column span {
  white-space: nowrap;
  padding-bottom: 5px;
}
.column i {
  flex: none;
  width: min(48px, 70%);
  background: linear-gradient(#8975eb, #c6bcf8);
  border-radius: 6px 6px 0 0;
}
.column:hover i,
.column:focus i {
  background: var(--purple);
}
.column small {
  display: block;
  padding: 7px 0;
}
</style>
