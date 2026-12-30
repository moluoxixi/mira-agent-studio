<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NInput, NTable } from 'naive-ui'
import { onMounted, ref } from 'vue'
import { can } from '../../../../../utils/request/platform.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { leave } from '../../../../../router/navigation.ts'
import { moment, pendingReason, protectChanges, useSubmission } from '../../../governance/public.ts'
import { balance, correctCharge, correctStatement, listAlerts, listCharges } from '../../client.ts'
import { correction, statement, yuan } from '../../composables/useCurrency.ts'

type Charge = Awaited<ReturnType<typeof listCharges>>[number]
const { run, busy, error, success } = useOperation()
const submit = useSubmission()
const totals = ref<Awaited<ReturnType<typeof balance>>>()
const alerts = ref<Awaited<ReturnType<typeof listAlerts>>>([])
const charges = ref<Charge[]>([])
const moreAlerts = ref(false)
const moreCharges = ref(false)
const selected = ref<Charge>()
const receipt = ref('')
const detail = ref('')
const batch = ref('')
const actual = ref('')
const delta = ref<number>()
const kinds: Record<string, string> = {
  limit: '超过预算',
  threshold: '达到预警线',
  unpriced: '缺少有效价格',
  overrun: '实际费用超过预留金额',
}
const states: Record<string, string> = {
  held: '已预留',
  sent: '等待结算',
  released: '已释放',
  settled: '已结算',
}
protectChanges(() => !!selected.value || !!batch.value)

async function loadCharges(append = false) {
  const result = await listCharges(append ? charges.value.at(-1) : undefined)
  charges.value = append ? [...charges.value, ...result] : result
  moreCharges.value = result.length === 100
}
async function loadAlerts(append = false) {
  const result = await listAlerts(append ? alerts.value.at(-1) : undefined)
  alerts.value = append ? [...alerts.value, ...result] : result
  moreAlerts.value = result.length === 100
}
async function refresh() {
  selected.value = undefined
  batch.value = ''
  if (can('budget.balance')) totals.value = await balance()
  if (can('budget.ledger')) await loadCharges()
  if (can('budget.alerts')) await loadAlerts()
}
function edit(item: Charge) {
  selected.value = item
  receipt.value = ''
  detail.value = ''
  actual.value = ''
  delta.value = undefined
}
function correct() {
  const item = selected.value
  if (!item) return
  void run(async () => {
    const line = correction(item, receipt.value, actual.value, detail.value)
    if (
      !window.confirm(
        (item.revision === 0 ? '补登供应方账单并结清预留，实收 ' : '将本次用量的总实收更正为 ') +
          yuan(line.actualE8) +
          ' 元？原记录会保留。',
      )
    )
      return
    const result = await submit(correctCharge, line)
    if (
      result.revision !== line.expectedRevision + 1 ||
      result.deltaE8 !== line.actualE8 - (item.actualE8 ?? 0)
    )
      throw new Error('回执金额或修订不符，请先刷新账单核查。')
    delta.value = result.deltaE8
    await refresh()
  })
}
function amendBatch() {
  void run(async () => {
    const plan = statement(batch.value, charges.value)
    if (
      !window.confirm(
        '确认更正 ' +
          plan.items.length +
          ' 笔结算，合计差额 ' +
          yuan(plan.deltaE8) +
          ' 元？任一条目不符时整批保留原账。',
      )
    )
      return
    const result = await submit(correctStatement, { items: plan.items })
    if (result.count !== plan.items.length || result.deltaE8 !== plan.deltaE8)
      throw new Error('回执金额或条数不符，请先刷新账单核查。')
    delta.value = result.deltaE8
    await refresh()
  })
}
onMounted(() => run(refresh))
</script>

<template>
  <div class="p-page" :aria-busy="busy">
    <div class="p-heading">
      <div>
        <h1>用量与费用</h1>
        <p>按企业预算查看预留和结算。所有金额均以人民币元列示。</p>
      </div>
      <Btn :why="busy && pendingReason" @click="leave() && run(refresh)">刷新用量</Btn>
    </div>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
    <p v-if="success || delta != null" role="status" class="p-success">
      {{ delta != null ? '已更正，结算差额 ' + yuan(delta) + ' 元。' : success }}
    </p>
    <section v-if="totals" class="p-panel p-stack">
      <div class="p-between">
        <h2>企业预算</h2>
        <span class="p-badge">规则版本 {{ totals.ruleRevision }}</span>
      </div>
      <div class="p-form">
        <div>
          <p class="p-muted">预算上限</p>
          <strong>{{ yuan(totals.limitE8) }}</strong>
        </div>
        <div>
          <p class="p-muted">已结算</p>
          <strong>{{ yuan(totals.spentE8) }}</strong>
        </div>
        <div>
          <p class="p-muted">预留中</p>
          <strong>{{ yuan(totals.heldE8) }}</strong>
        </div>
        <div>
          <p class="p-muted">基础预算余额</p>
          <strong>{{ yuan(totals.limitE8 - totals.spentE8 - totals.heldE8) }}</strong>
        </div>
      </div>
      <div v-if="totals.limitE8" class="bar" aria-hidden="true">
        <span :style="{ width: (100 * totals.spentE8) / totals.limitE8 + '%' }" />
        <span :style="{ width: (100 * totals.heldE8) / totals.limitE8 + '%' }" />
      </div>
    </section>
    <form v-if="selected" class="p-panel p-stack" @submit.prevent="correct">
      <h2>{{ selected.revision === 0 ? '补登用量' : '更正结算' }} · {{ selected.purpose }}</h2>
      <p v-if="selected.revision === 0" class="p-muted">
        价格修订 {{ selected.priceRevision }} · 每{{ selected.unit === 'request' ? '次请求' : '个令牌' }}
        {{ yuan(selected.unitE8 ?? 0) }} 元。 仅凭供应方账单结清预留，原调用结果保持不变。
      </p>
      <p v-else class="p-muted">依据 {{ selected.reference }} · 当前 {{ yuan(selected.actualE8 ?? 0) }} 元</p>
      <div class="p-form">
        <label v-if="selected.revision === 0" class="p-field"
          >{{ selected.unit === 'request' ? '计费请求数（0 或 1）' : '计费令牌数'
          }}<TrimInput
            v-model="detail"
            maxlength="16"
            :input-props="{ inputmode: 'numeric', required: true }"
        /></label>
        <label v-else-if="selected.receipt || (selected.revision ?? 0) > 1" class="p-field"
          >上次回执编号<TrimInput v-model="detail" maxlength="96" :input-props="{ required: true }"
        /></label>
        <label class="p-field"
          >新回执编号<TrimInput v-model="receipt" maxlength="96" :input-props="{ required: true }"
        /></label>
        <label class="p-field"
          >{{ selected.revision === 0 ? '账单总实收' : '更正后的总实收' }}（元）<TrimInput
            v-model="actual"
            placeholder="例如 0.0032"
            :input-props="{ inputmode: 'decimal', required: true }"
        /></label>
      </div>
      <div class="p-actions">
        <Btn :why="busy && pendingReason" @click="selected = undefined">取消</Btn>
        <Btn
          type="primary"
          attr-type="submit"
          :why="
            (busy && pendingReason) ||
            (selected.revision === 0 && !detail && '请按原计费单位填写账单数量。') ||
            ((!!selected.receipt || (selected.revision ?? 0) > 1) &&
              !detail &&
              '请核对并填写上次回执编号。') ||
            ((!receipt || !actual) && '请先填写新回执编号及总实收。')
          "
          >{{ selected.revision === 0 ? '核对并补登' : '核对并更正' }}</Btn
        >
      </div>
    </form>
    <section v-if="can('budget.ledger')" class="p-panel p-stack">
      <h2>计费记录</h2>
      <details v-if="can('budget.correct') && !selected">
        <summary>按供应方账单批量核对</summary>
        <form class="p-stack" @submit.prevent="amendBatch">
          <p class="p-muted">
            每行依次填写调用编号、新回执编号、总实收（元）。再次更正时在第 4
            列填写上次回执编号。补登未决用量时，第 4 列填写账单数量。请用制表符分列，最多 500 行。
          </p>
          <p>
            首次更正示例（模拟数据）<code class="example">{{ 'call_001\tbill_001\t0.0032' }}</code>
          </p>
          <label class="p-field"
            >账单明细<NInput
              type="textarea"
              v-model:value="batch"
              :rows="4"
              maxlength="250000"
              placeholder="可从表格粘贴，不含表头。"
              :input-props="{ required: true }"
            />
          </label>
          <div class="p-actions">
            <Btn :why="busy && pendingReason" @click="batch = ''">清空</Btn>
            <Btn
              attr-type="submit"
              type="primary"
              :why="(busy && pendingReason) || (!batch.trim() && '请先粘贴至少一行已核对的账单。')"
              >核对批次</Btn
            >
          </div>
        </form>
      </details>
      <div v-if="charges.length" class="p-table ledger">
        <NTable>
          <thead>
            <tr>
              <th>用途</th>
              <th class="money">实收</th>
              <th>状态</th>
              <th class="money">预留上限</th>
              <th>预留时间</th>
              <th>价目版本</th>
              <th>明细</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in charges" :key="item.reference">
              <td>{{ item.purpose }}</td>
              <td class="money" data-label="实收">{{ item.actualE8 == null ? '—' : yuan(item.actualE8) }}</td>
              <td>{{ item.revision === 0 ? '待补登' : states[item.state] }}</td>
              <td class="money" data-label="预留上限">{{ yuan(item.maximumE8) }}</td>
              <td class="secondary">{{ moment(item.reservedMs) }}</td>
              <td class="secondary">价目 {{ item.priceRevision }}</td>
              <td class="detail">
                <details>
                  <summary>查看明细</summary>
                  <code>{{ item.reference }}</code>
                  <p v-if="can('budget.correct') && item.origin">
                    调用编号 {{ item.origin }} · 修订 {{ item.revision ?? '待结算' }}
                    <span v-if="item.receipt"> · 上次回执 {{ item.receipt }}</span>
                    <span v-if="item.unit"> · 按{{ item.unit === 'token' ? '令牌' : '请求' }}计量</span>
                  </p>
                  <Btn
                    v-if="
                      can('budget.correct') &&
                      item.origin &&
                      (item.state === 'settled' || item.revision === 0)
                    "
                    :why="
                      (busy && pendingReason) ||
                      (!!batch && '请先完成或清空批量核对。') ||
                      (!!selected && '请先完成或取消当前更正。')
                    "
                    @click="edit(item)"
                    >{{ item.revision === 0 ? '补登用量' : '更正' }}</Btn
                  >
                </details>
              </td>
            </tr>
          </tbody>
        </NTable>
      </div>
      <p v-else-if="!busy" class="p-muted">暂无计费记录。</p>
      <Btn v-if="moreCharges" :why="busy && pendingReason" @click="run(() => loadCharges(true))"
        >加载更早记录</Btn
      >
    </section>
    <section v-if="can('budget.alerts')" class="p-panel p-stack">
      <h2>预算预警</h2>
      <div v-for="item in alerts" :key="item.alertId" class="p-between">
        <span>{{ kinds[item.kind] ?? item.kind }} · 规则 {{ item.rule }} · 编号 {{ item.alertId }}</span
        ><time>{{ moment(item.createdAt) }}</time>
      </div>
      <p v-if="!alerts.length && !busy" class="p-muted">暂无预算预警。</p>
      <Btn v-if="moreAlerts" :why="busy && pendingReason" @click="run(() => loadAlerts(true))">更早预警</Btn>
    </section>
  </div>
</template>

<style scoped src="../ledger.css"></style>
<style scoped>
strong {
  display: block;
  font-size: 22px;
  font-weight: 600;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
  margin-top: 4px;
}
.bar {
  display: flex;
  width: 100%;
  height: 8px;
  border-radius: 6px;
  overflow: hidden;
  background: #eef0f6;
}
.bar span {
  flex-shrink: 0;
  background: var(--purple);
}
.bar span + span {
  background: #c3b4fa;
}
td {
  font-variant-numeric: tabular-nums;
}
summary {
  color: var(--accent);
  cursor: pointer;
}
code {
  display: block;
  max-width: 26ch;
  overflow-wrap: anywhere;
}
.example {
  max-width: none;
  white-space: pre-wrap;
  tab-size: 4;
}
</style>
