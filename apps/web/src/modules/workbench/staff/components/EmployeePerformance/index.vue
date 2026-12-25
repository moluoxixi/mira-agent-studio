<script setup lang="ts">
import { staffApi } from '../../client'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Download, ChevronRight } from '@lucide/vue'
import { caseLabels, type EmployeeView } from '@mira/domain/staff'
import type { StaffPerformance, Lane } from '@mira/contracts/staff'
import { team, state } from '../../../../../composables/useSession'
import { dateTime } from '../../../../../utils/time'
import { admin } from '../../../../../permissions/access'
import { go } from '../../../../../router/navigation'
import { csv } from '../../../../../utils/files/download'

const props = defineProps<{ employee: EmployeeView }>()
const emit = defineEmits<{ open: [id: string] }>()
const lane = ref<Lane>(props.employee.manage ? 'post' : 'personal')
const days = ref(0)
const scope = computed(() => (lane.value === 'post' ? '岗位工作' : '我的个人委托'))
const report = shallowRef<StaffPerformance>(),
  error = ref(''),
  exporting = ref(false)
const t = team.value.id,
  user = state.value.me.id
const money = (n?: number) =>
  n === undefined ? '—' : '¥' + n.toLocaleString('zh-CN', { maximumFractionDigits: 8 })
const rate = (n?: number) => (n === undefined ? '—' : n + '%')
const verdict = (i: StaffPerformance['items'][number]) =>
  i.firstPassed ? '首次通过' : i.passed ? '最终通过' : i.reviewed ? '未通过' : '未验收'
let seq = 0
async function load(download = false) {
  const n = ++seq
  if (download) exporting.value = true
  try {
    const value = await staffApi(t, user).performance(props.employee.id, lane.value, days.value, download)
    if (seq !== n || t !== team.value.id || user !== state.value.me.id) return
    report.value = value
    error.value = ''
    if (download)
      csv(props.employee.code + '-' + scope.value + '-' + (days.value ? '近' + days.value + '天' : '全部'), [
        [
          '工号',
          '事项编号',
          '范围',
          '事项',
          '创建时间',
          '截止时间',
          '结束时间',
          '状态',
          '验收结果',
          '人工接管',
          '超时',
          '已计费用（元）',
          '费用口径',
        ],
        ...value.items.map((i) => [
          props.employee.code,
          i.id,
          scope.value,
          i.title,
          dateTime(i.created),
          dateTime(i.deadline),
          i.ended ? dateTime(i.ended) : '',
          caseLabels[i.status],
          verdict(i),
          i.takeover ? '是' : '否',
          i.overdue ? '是' : '否',
          i.cost,
          i.unpriced ? '含未定价或待核对项' : i.estimated ? '含估算' : '已计价',
        ]),
      ])
  } catch (e) {
    if (seq === n) {
      report.value = undefined
      error.value = (e as Error).message
    }
  } finally {
    if (download) exporting.value = false
  }
}
watch(
  [lane, days],
  () => {
    report.value = undefined
    void load()
  },
  { immediate: true },
)
watch(
  () => props.employee,
  () => {
    if (!exporting.value) void load()
  },
)
onBeforeUnmount(() => {
  seq++
})
const exportReason = computed(() =>
  exporting.value
    ? '正在核对导出范围，请等待完成'
    : !report.value?.items.length
      ? '暂无可导出的事项，请切换范围或先交办工作'
      : '',
)
</script>
<template>
  <div class="stack performance">
    <div class="row wrap">
      <select aria-label="报告范围" v-model="lane" v-if="employee.manage">
        <option value="post">岗位工作</option>
        <option value="personal">我的个人委托</option>
      </select>
      <select aria-label="报告周期" v-model.number="days">
        <option :value="0">全部</option>
        <option :value="1">今天</option>
        <option :value="7">近 7 天</option>
        <option :value="30">近 30 天</option>
      </select>
      <Btn class="secondary push" :why="exportReason" @click="load(true)"><Download />导出明细</Btn>
    </div>
    <p v-if="error" class="info warn">
      {{ error }} <button class="text-btn" @click="load()">重新核对</button>
    </p>
    <p v-else-if="!report" class="hint">正在核对办理和计费记录…</p>
    <template v-else>
      <section class="ledger">
        <div class="row wrap">
          <h3>{{ scope }} · 办理 {{ report.total }} 件</h3>
          <code class="push">{{ employee.code }}</code>
        </div>
        <p>
          已结案 {{ report.completed }} 件 · 办理中
          {{ report.total - report.completed - report.cancelled }} 件 · 已取消 {{ report.cancelled }} 件
        </p>
        <div v-if="report.reviewed" class="track" aria-label="验收通过情况">
          <span :style="{ flex: report.firstPassed }" /><span
            :style="{ flex: report.passed - report.firstPassed }"
          /><span :style="{ flex: report.reviewed - report.passed }" />
        </div>
        <p v-if="report.reviewed">
          {{ report.reviewed }} 件已验收，{{ report.firstPassed }} 件首次通过，{{
            report.passed - report.firstPassed
          }}
          件后续通过，{{ report.reviewed - report.passed }} 件未通过。
        </p>
        <p v-else>目前没有人工验收记录。模型完成回答后，仍须人工核对。</p>
        <dl>
          <div>
            <dt>首次通过率</dt>
            <dd>{{ rate(report.firstPassRate) }}</dd>
          </div>
          <div>
            <dt>最终通过率</dt>
            <dd>{{ rate(report.passRate) }}</dd>
          </div>
          <div>
            <dt>接管率 · {{ report.takeovers }} 件</dt>
            <dd>{{ rate(report.takeoverRate) }}</dd>
          </div>
          <div>
            <dt>超时事项</dt>
            <dd>{{ report.overdue }} 件</dd>
          </div>
          <div>
            <dt>已计费用</dt>
            <dd>{{ money(report.cost) }}</dd>
          </div>
          <div>
            <dt>单件成本</dt>
            <dd>{{ money(report.unitCost) }}</dd>
          </div>
        </dl>
        <p v-if="report.unpriced" class="danger-text">
          有未定价或待核对的调用，费用尚不完整，暂不计算单件成本。
        </p>
        <p v-if="report.estimated">已计费用含估算，以对账后的金额为准。</p>
        <p v-if="report.savedMinutes !== undefined">
          按人工基线 {{ report.baselineMinutes }} 分钟/件及复核用时估算，{{
            report.savedMinutes >= 0 ? '节省' : '增加'
          }}
          {{ Math.abs(report.savedMinutes) }} 分钟。
        </p>
      </section>
      <p class="hint">
        按北京时间和事项创建时间统计，试岗不计入。待确认的结果经「确认结案」计为通过，选择「继续办理」计为返工。人工接管后直接结案计为未通过。返工和重试的费用计回原事项。
        通过率按已验收事项计算，接管率和单件成本按全部办理事项计算。
      </p>
      <button v-if="admin && lane === 'post'" class="text-btn" @click="go('usage')">
        查看工号预算与人工基线<ChevronRight />
      </button>
      <section>
        <h3>办理明细</h3>
        <p v-if="!report.total" class="hint">当前范围暂无正式事项，可切换范围或周期。</p>
        <button v-for="item in report.items" :key="item.id" class="entry" @click="emit('open', item.id)">
          <span class="grow ellipsis"
            ><strong class="ellipsis">{{ item.title }}</strong
            ><small
              >{{ caseLabels[item.status] }} · {{ verdict(item) }}{{ item.takeover ? ' · 接管' : ''
              }}{{ item.overdue ? ' · 超时' : '' }}</small
            ></span
          >
          <span>{{ item.unpriced ? '待核对' : money(item.cost) }}</span><ChevronRight :size="15" />
        </button>
      </section>
    </template>
  </div>
</template>
<style scoped>
.performance select {
  width: auto;
  max-width: 100%;
}
.performance .text-btn {
  align-self: flex-start;
}
.ledger {
  background: var(--paper);
  border-radius: 14px;
  padding: 20px;
}
.ledger code {
  font-size: 12px;
  color: var(--soft);
}
.ledger p,
.performance section > .hint {
  margin-top: 8px;
  color: var(--text);
  font-size: 13px;
}
.ledger .danger-text {
  color: var(--red);
}
.track {
  display: flex;
  height: 8px;
  border-radius: 6px;
  overflow: hidden;
  margin-top: 18px;
}
.track span {
  background: var(--green);
}
.track span + span {
  background: var(--purple);
}
.track span:last-child {
  background: var(--line);
}
dl {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 18px 12px;
  margin: 18px 0 0;
  padding: 16px 0 0;
  border-top: 1px solid var(--line);
}
dt {
  font-size: 12px;
  color: var(--text);
}
dd {
  font-size: clamp(16px, 1.5vw, 21px);
  font-weight: 600;
  margin: 3px 0 0;
  font-variant-numeric: tabular-nums;
}
.entry {
  display: flex;
  width: 100%;
  justify-content: flex-start;
  text-align: left;
  border-bottom: 1px solid var(--line);
  padding: 13px 0;
}
.entry small {
  display: block;
  margin-top: 5px;
}
.entry:hover {
  color: var(--purple);
}
@media (max-width: 620px) {
  dl {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .ledger {
    padding: 14px;
  }
}
</style>
