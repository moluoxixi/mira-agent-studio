<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { WorkItem } from '@mira/domain/web'
import { verdictLabel, rangeLabel } from '@mira/domain/verification'
import { receiptNotice } from '../../../business/public'
import type { RowRange } from '@mira/contracts/verification'
import { requestVerification } from '../../api'
import { attempt, confirmAction, close, toast, ui } from '../../../../../composables/useUi'
import { dateTime } from '../../../../../utils/time'
import { state, team } from '../../../../../composables/useSession'

const props = defineProps<{ item: WorkItem }>()
const emit = defineEmits<{ changed: [] }>()
const report = computed(() => {
  const j = props.item
  return j.team === team.value.id &&
    j.owner === state.value.me.id &&
    !j.withheld &&
    !j.assignment &&
    j.status === 'done'
    ? j.dataVerification
    : undefined
})
const missingReceipt = computed(() => {
  const j = props.item
  if (
    j.team !== team.value.id ||
    j.owner !== state.value.me.id ||
    j.withheld ||
    j.assignment ||
    j.status !== 'error'
  )
    return
  return j.actions?.find(
    (s) =>
      !s.parent &&
      (s.kind === 'operation' || s.kind === 'resource') &&
      (s.status === 'uncertain' ||
        s.status === 'error' ||
        s.outcome === 'accepted' ||
        s.outcome === 'unavailable'),
  )
})
const scopes = {
  all: '逐行核对',
  lookup: '按编号查找',
  document: '单据核对',
  receipt: '业务回执',
  unavailable: '原始记录',
}
const states: Record<RowRange['state'], string> = {
  checked: '成功检查',
  failed: '检查失败',
  pending: '未处理',
}
const visible = ref(12)
watch(
  () => report.value?.at,
  () => {
    visible.value = 12
  },
)
const attention = computed(() => report.value?.checks.filter((c) => c.status !== 'verified') || [])
const allowed = computed(() => props.item.via === 'web' && !!props.item.runId)
const working = ref(false)
const blocked = computed(() => (working.value || ui.pending ? '正在处理请求，请等待本次操作完成后再试' : ''))
async function apply(op: 'continue' | 'correct', at: number) {
  if (blocked.value || !allowed.value || at !== report.value?.at) return
  const { id, runId, team } = props.item
  working.value = true
  try {
    const updated = await attempt(() => requestVerification({ op, id, runId, team, at }))
    if (id !== props.item.id || runId !== props.item.runId) return
    emit('changed')
    if (updated) toast(op === 'continue' ? '已更新数据核验进度' : '已根据原始记录更正并复核')
  } finally {
    working.value = false
  }
}
function correct(at: number) {
  confirmAction(
    '按原始记录更正本轮回答？',
    '将用本轮获准资料的计算结果替换回答并重新核对。仅在本地计算，不调用模型或重新提交业务。',
    () => {
      close()
      return apply('correct', at)
    },
    '更正并复核',
  )
}
</script>
<template>
  <section v-if="report" class="card verification" aria-label="数据核验">
    <header class="row wrap">
      <strong>{{ item.operationResult && !report.corrected ? '生成回答核验' : '数据核验' }}</strong>
      <span class="verdict" :class="report.status">{{ verdictLabel[report.status] }}</span>
      <span class="hint">{{ scopes[report.scope] }} · {{ dateTime(report.at) }}</span>
    </header>
    <p v-if="report.corrected" class="hint">已按本轮原始数据生成并再次核对。</p>
    <p v-else-if="item.operationResult && report.status !== 'verified'" class="hint">
      {{ receiptNotice(item.operationResult.kind, item.operationResult.fields) }}
    </p>
    <div v-if="attention.length" class="findings" aria-live="polite">
      <div v-for="(finding, i) of attention.slice(0, 4)" :key="i">
        <b :class="finding.status">{{ finding.field }}</b> · {{ finding.reason }}
        <span v-if="finding.reported">，回答称 {{ finding.reported }}</span>
        <span v-if="finding.expected">，依据为 {{ finding.expected }}</span>
      </div>
      <small v-if="attention.length > 4">另有 {{ attention.length - 4 }} 项，见下方核对依据。</small>
    </div>
    <div v-for="t of report.tables" :key="t.source" class="source stack">
      <div class="row wrap">
        <b>{{ t.source }}</b>
        <small>{{ t.target ? '仅查 ' + t.target : t.mode === 'all' ? '全表范围' : '单据字段' }}</small>
        <small class="hint">数据读取于 {{ dateTime(t.dataAt) }}</small>
        <small v-if="t.asOf" class="hint">原始记录时间 {{ dateTime(t.asOf) }}</small>
      </div>
      <div class="numbers">
        <div>
          总数据行<b>{{ t.total }}</b>
        </div>
        <div>
          成功检查<b>{{ t.checked }}</b>
        </div>
        <div>
          失败<b :class="{ wrong: t.failed }">{{ t.failed }}</b>
        </div>
        <div>
          未处理<b :class="{ unknown: t.pending }">{{ t.pending }}</b>
        </div>
      </div>
      <p v-if="t.target" class="hint">仅检查编号匹配的行。其余行不计入未处理，不对全表作结论。</p>
      <p v-if="t.source.includes('工作表')" class="hint">
        仅核对上传时提取的可见内容。数据序号不含表头、空行和隐藏行。
      </p>
      <p v-if="t.problem" class="unknown">{{ t.problem }}</p>
      <p v-else-if="t.failed || t.pending" class="unknown">检查未完成。下方仅统计成功检查的行。</p>
      <div v-if="(t.totals.length || t.states.length) && t.mode === 'all'" class="row wrap totals">
        <span v-for="m of t.totals" :key="m.field + m.unit"
          >{{ m.field }}合计 <b>{{ m.value }}{{ m.unit }}</b></span
        >
        <span v-for="s of t.states" :key="s.field + s.value"
          >{{ s.value }} <b>{{ s.count }} 笔</b></span
        >
      </div>
      <details v-if="t.ranges.length" :open="!!(t.failed || t.pending)">
        <summary>数据序号与进度</summary>
        <div class="ranges">
          <p v-for="r of t.ranges.slice(0, visible)" :key="r.from">
            <b :class="{ wrong: r.state === 'failed', unknown: r.state === 'pending' }">{{
              states[r.state]
            }}</b>
            · 第 {{ rangeLabel(r) }} 条<span v-if="r.reason"> · {{ r.reason }}</span>
          </p>
          <button v-if="visible < t.ranges.length" type="button" class="text-btn" @click="visible += 30">
            查看更多范围
          </button>
        </div>
      </details>
      <template v-if="t.rows.length">
        <strong>{{ t.mode === 'all' ? '异常明细' : '匹配记录' }} · {{ t.rows.length }} 条</strong>
        <div class="records">
          <div v-for="row of t.rows.slice(0, visible)" :key="row.row" class="record">
            <p class="row wrap">
              <b>第 {{ row.row }} 条数据</b>
              <small class="hint">来源第 {{ row.line }} 行</small>
              <span v-if="row.issues.length" class="wrong">{{ row.issues.join('、') }}</span>
            </p>
            <div class="row wrap">
              <span v-for="(value, field) of row.values" :key="field"
                >{{ field }} <b>{{ value }}</b></span
              >
            </div>
          </div>
          <button v-if="visible < t.rows.length" type="button" class="text-btn" @click="visible += 30">
            查看更多记录
          </button>
        </div>
      </template>
      <p v-else-if="!t.failed && !t.pending && !t.problem" class="hint">
        {{ t.mode === 'lookup' ? '未查到匹配记录。' : '已检查的字段中未发现异常。' }}
      </p>
    </div>
    <details class="checks">
      <summary>逐项核对依据 · {{ report.checks.length }} 项</summary>
      <div v-for="(c, i) of report.checks" :key="i" class="fact">
        <b :class="c.status">{{ verdictLabel[c.status] }}</b> · {{ c.field }}
        <span v-if="c.reported"> · 回答值 {{ c.reported }}</span>
        <span v-if="c.expected"> · 原始值 {{ c.expected }}</span>
        <p class="hint">{{ c.source }} · {{ c.reason }}</p>
      </div>
    </details>
    <p v-if="!report.tables.length" class="hint">核对时间 {{ dateTime(report.dataAt) }}</p>
    <p class="next">
      {{
        report.canCorrect && item.policyVerification
          ? '本轮同时涉及制度依据，请核对原文并申请人工复核。'
          : report.next
      }}
    </p>
    <div
      class="row wrap"
      v-if="allowed && (report.canContinue || (report.canCorrect && !item.policyVerification))"
    >
      <Btn v-if="report.canContinue" class="secondary sm" :why="blocked" @click="apply('continue', report.at)"
        >继续核对剩余行</Btn
      >
      <Btn v-else class="secondary sm" :why="blocked" @click="correct(report.at)">更正并复核</Btn>
      <small class="hint">只读取本轮资料，不重发业务操作。</small>
    </div>
  </section>
  <section v-else-if="missingReceipt" class="card verification" aria-label="数据核验">
    <header class="row wrap">
      <strong>数据核验</strong><b class="unknown">无法核验</b>
      <span class="hint">{{ dateTime(missingReceipt.updated) }}</span>
    </header>
    <p v-if="missingReceipt.outcome === 'accepted'">
      业务系统已受理，尚未返回最终结果。请核对回执，切勿重复提交。
    </p>
    <p v-else-if="missingReceipt.status === 'uncertain'">
      尚未取得最终回执。请先联系业务负责人核对，切勿重复办理。
    </p>
    <p v-else>未取得可核对的原始数据。请确认业务系统和访问权限后再查询。</p>
  </section>
</template>
<style scoped>
.verification {
  margin: 16px 0;
  padding: 16px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  overflow-wrap: anywhere;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text);
}
.verification header {
  margin-bottom: 4px;
}
.verification strong,
.verification .numbers b {
  color: var(--ink);
}
.verification .row {
  gap: 6px 12px;
}
.verification .wrong {
  color: var(--red);
}
.verification .verified {
  color: var(--green);
}
.verification .unknown {
  color: #93570d;
}
.verification .verdict {
  font-weight: 600;
}
.findings,
.numbers,
.record {
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--muted);
}
.findings {
  display: grid;
  gap: 5px;
}
.source {
  gap: 9px;
}
.source + .source,
.checks {
  border-top: 1px solid var(--line);
  padding-top: 10px;
}
.numbers {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  font-size: 12px;
}
.numbers b {
  display: block;
  font-size: 17px;
  font-variant-numeric: tabular-nums;
}
.totals span {
  font-variant-numeric: tabular-nums;
}
summary {
  cursor: pointer;
  color: var(--purple);
  width: fit-content;
}
.ranges,
.records {
  display: grid;
  gap: 6px;
  max-height: 285px;
  overflow: auto;
  overscroll-behavior: contain;
}
.ranges,
.fact {
  padding-top: 8px;
}
.record {
  display: grid;
  gap: 4px;
}
.verification .hint,
.verification small {
  font-size: 12px;
}
@media (max-width: 540px) {
  .verification {
    padding: 12px;
  }
  .numbers {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .verification .row {
    gap: 5px 9px;
  }
}
</style>
