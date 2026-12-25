<script setup lang="ts">
import { computed, ref } from 'vue'
import { admin } from '../../../../../permissions/access'
import { dateTime } from '../../../../../utils/time'
import { go } from '../../../../../router/navigation'
import { member, modelName, team } from '../../../../../composables/useSession'
import {
  type Report,
  type Panel,
  type Drill,
  type Dialog,
  pricing,
  purposes,
  ledgerStatuses,
  yuan,
  roundMoney,
} from '@mira/domain/billing'
import { category, feeSource } from '@mira/domain/billing-csv'
import { logPath } from '@mira/domain/logs'
import Empty from '../../../../../components/Empty/index.vue'
const props = defineProps<{
  data: Report
  panel: Panel
  drill: Drill
  open: Dialog
  openLog: (id: string) => void
}>()
const visible = ref(30)
const entries = computed(() => props.data.charges.slice(0, visible.value))
const agent = (id: string) => team.value.agents.find((a) => a.id === id)?.draft.name || id
const byCost = { failure: '失败', retry: '重试', rework: '返工', review: 'AI 评审' } as const
</script>
<template>
  <section class="web-card stack">
    <div class="row wrap">
      <h3 class="grow">
        已计费用
        {{
          !data.totals.cost && (data.totals.unpriced || data.totals.pending)
            ? '尚未计价'
            : yuan(data.totals.cost)
        }}
      </h3>
      <button v-if="admin" class="primary" @click="open('invoice.import')">导入上游账单</button>
    </div>
    <div class="row wrap">
      <span>外部服务与工作区 {{ yuan(data.totals.externalCost) }}</span
      ><span v-for="(label, k) in byCost">{{ label }} {{ yuan(data[k]) }}</span>
    </div>
    <p class="hint">
      按调用编号去重。失败、重试、返工和评审可重叠，不另加到合计中。已计费用含估算
      {{ yuan(data.totals.estimatedCost) }}，另有预留 {{ yuan(data.totals.reserved) }}。
    </p>
    <p v-if="data.restricted.calls || data.restricted.external" class="info">
      授权范围外的费用 {{ yuan(data.restricted.cost) }} 仅计入汇总。
    </p>
    <p v-if="data.totals.legacy" class="info">
      {{ data.totals.legacy }} 次旧运行缺少逐笔记录，保留可用的历史合计。
    </p>
  </section>
  <section class="web-card stack">
    <div class="row wrap">
      <h3 class="grow">调用明细 · {{ data.charges.length }} 笔</h3>
      <span class="hint">按请求时间倒序，展开查看计价依据</span>
    </div>
    <details class="bill-detail" v-for="c in entries" :key="c.id">
      <summary>
        <span class="pill" :class="{ accent: c.kind === 'model' }">{{ category(c) }}</span>
        {{ c.service || modelName(c.model) }} · {{ purposes[c.purpose] }} · {{ ledgerStatuses[c.status] }}
        <strong>{{ yuan(c.amount) }}</strong> <small>{{ feeSource(c) }} · {{ dateTime(c.at) }}</small>
      </summary>
      <div class="stack small">
        <div class="row wrap">
          <button class="text-btn" @click="openLog(c.id)">调用 {{ c.id }} ↗</button>
          <button class="text-btn" @click="drill('root', c.root)">根任务 {{ c.root }}</button>
          <button v-if="c.staffCase" class="text-btn" @click="drill('staffCase', c.staffCase)">
            事项 {{ c.staffCase }}
          </button>
          <button class="text-btn" @click="openLog(c.run)">运行 {{ c.run }} ↗</button>
          <button v-if="c.parent" class="text-btn" @click="go(logPath(c.parent, team.id))">
            父运行 {{ c.parent }} ↗
          </button>
        </div>
        <p>
          调用链 {{ c.trace }} · {{ member(c.user) }} · {{ agent(c.agent) }}
          <template v-if="c.employee"> · 工号 {{ member(c.employee) }}</template> ·
          {{ c.end == null ? '执行中' : c.end - c.at + ' 毫秒' }}
        </p>
        <p v-if="c.kind === 'model'">
          {{ pricing[c.pricing] }} · 输入 {{ c.input ?? '待核对' }} / 输出 {{ c.output ?? '待核对' }} Token ·
          每百万输入 {{ yuan(c.inputPrice) }} / 输出 {{ yuan(c.outputPrice) }}
          <span v-if="c.estimated"> · 原用量为估算</span>
        </p>
        <p v-else>{{ pricing[c.pricing] }} · {{ c.units }} {{ c.unit }} · 单价 {{ yuan(c.price) }}</p>
        <p>
          原预留 {{ yuan(c.reservedCost) }} · 原账 {{ yuan(c.original) }} · 实收
          {{ c.receipt || (c.source === 'provider' && c.amount != null) ? yuan(c.amount) : '未回传' }}
          <template v-if="c.receipt">
            · 回执 {{ c.receipt }} · 累计调整
            {{ yuan(roundMoney((c.amount || 0) - (c.original || 0))) }}</template
          >
        </p>
        <p class="info" v-if="c.pending">
          用量未知，保留未结清的预留。请核对回执并导入实收及 Token，避免重复发送。
        </p>
        <div class="row wrap" v-if="admin && ['done', 'error', 'cancelled'].includes(c.status)">
          <button class="secondary sm" @click="open('invoice.import', { call: c.id, corrects: c.receipt })">
            {{ c.receipt ? '更正回执' : '录入实收' }}
          </button>
        </div>
      </div>
    </details>
    <button v-if="visible < data.charges.length" class="secondary" @click="visible += 30">
      加载更多调用
    </button>
    <Empty
      v-if="!entries.length"
      title="没有可查看的逐笔调用"
      detail="没有发出模型请求的审批和恢复操作仅出现在运行监控中。"
    />
  </section>
  <section v-if="admin" class="web-card stack">
    <h3>账单核对 · 待匹配 {{ panel.invoices.filter((i) => !i.matched).length }}</h3>
    <div v-if="panel.invoices.length" class="bill-scroll">
      <table>
        <thead>
          <tr>
            <th>回执编号</th>
            <th>导入时间</th>
            <th>调用编号</th>
            <th>调整前</th>
            <th>实收</th>
            <th>差额</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="b in panel.invoices" :key="b.id">
            <td>{{ b.id }}</td>
            <td>{{ dateTime(b.at) }}</td>
            <td>{{ b.matched || b.call }}</td>
            <td>{{ yuan(b.prior) }}</td>
            <td>{{ yuan(b.amount) }}</td>
            <td>{{ b.delta == null ? '—' : yuan(b.delta) }}</td>
            <td>
              <button v-if="!b.matched" class="text-btn" @click="open('invoice.match', { id: b.id })">
                人工匹配</button
              ><button v-else class="text-btn" @click="go(logPath(b.matched, team.id))">已核对 ↗</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else class="hint">支持粘贴多条回执编号、调用编号及实收金额。未匹配的账单保留在这里，不参与扣减。</p>
  </section>
</template>
