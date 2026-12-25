<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Agent } from '@mira/domain/types'
import { compareBatches, type Batch, type Policy, type TrialResult } from '@mira/domain/quality-report'
import { expectation, isRequired } from '@mira/domain/quality'
import { requestQuality } from '../../api'
import { attempt, show, ui } from '../../../../../composables/useUi'
import { dateTime } from '../../../../../utils/time'
import { state, team } from '../../../../../composables/useSession'
import QualityResult from '../QualityResult/index.vue'
import QualityProgress from '../QualityProgress/index.vue'

const props = defineProps<{ agent: Agent; manage: boolean; policy: Policy }>()
const emit = defineEmits<{ changed: [message?: string] }>()
const version = ref<number | null>(null),
  batches = ref<Batch[]>([]),
  busy = ref(false),
  left = ref(''),
  right = ref('')
const hours = ref(props.policy.retestHours),
  confirmed = ref(false)
const currentSet = computed(() => props.agent.checks || [])
const selected = computed(() => batches.value.find((b) => b.id === right.value))
const base = computed(() => batches.value.find((b) => b.id === left.value))
const comparison = computed(() => selected.value && base.value && compareBatches(base.value, selected.value))
const model = computed(() => {
  const config =
    version.value == null
      ? props.agent.draft
      : props.agent.releases.find((r) => r.v === version.value)?.config
  return state.value.providers.find((m) => m.id === config?.model)
})
const pending = computed(() => (busy.value || ui.pending ? '请等待当前操作完成' : ''))
const runWhy = computed(
  () =>
    pending.value ||
    (!currentSet.value.length
      ? '请先保存至少一道题'
      : model.value?.provider !== 'local'
        ? '仅支持团队本机模型，请在编辑页切换模型并保存草稿'
        : !model.value.ready
          ? '本机模型未就绪，请先安装并启用'
          : ''),
)
const scheduleWhy = computed(
  () =>
    pending.value ||
    (hours.value && (!props.agent.live || !currentSet.value.length)
      ? '请先发布上线并保存样例'
      : hours.value && !confirmed.value
        ? '请核对并确认样例已经脱敏'
        : ''),
)
const label = (b: Batch) =>
  (b.version ? '上线 v' + b.version : '草稿 r' + b.rev) +
  ' · 题集 v' +
  b.checkRev +
  ' · ' +
  dateTime(b.at) +
  ' · ' +
  b.id.slice(0, 6)
const status = (r?: TrialResult) =>
  r ? (r.passed ? '通过' : r.status === 'unknown' ? '未核验' : '未通过') : '无此题'
async function load() {
  const id = props.agent.id
  const data = await attempt(() => requestQuality<Batch[]>({ team: team.value.id, op: 'history', agent: id }))
  if (!data || id !== props.agent.id) return
  batches.value = data
  if (!selected.value) right.value = data[0]?.id || ''
  if (!base.value) left.value = data[1]?.id || ''
}
watch(
  () => [props.agent.checkRev, props.agent.rev, props.agent.live, state.value.stamp],
  () => void load(),
  { immediate: true },
)
watch(
  () => props.policy.rev,
  () => {
    hours.value = props.policy.retestHours
    confirmed.value = false
  },
)
async function batch() {
  if (!confirm('请确认题库已脱敏。将使用本机模型逐题试跑并保存结果，所有操作均为模拟。')) return
  const a = props.agent
  busy.value = true
  const result = await attempt(() =>
    requestQuality<Batch>({
      team: team.value.id,
      op: 'batch',
      agent: a.id,
      rev: a.rev,
      checkRev: a.checkRev || 0,
      version: version.value,
      confirm: true,
    }),
  )
  busy.value = false
  if (result) {
    left.value = right.value
    right.value = result.id
    await load()
    emit('changed', '试跑报告已保存')
  }
}
async function stop() {
  await attempt(() => requestQuality({ team: team.value.id, op: 'stop', agent: props.agent.id }))
}
async function schedule() {
  const result = await attempt(() =>
    requestQuality({
      ...props.policy,
      team: team.value.id,
      op: 'policy',
      agent: props.agent.id,
      retestHours: hours.value,
      confirm: confirmed.value,
    }),
  )
  if (result) emit('changed', hours.value ? '已启用定期复测' : '已关闭定期复测')
}
</script>
<template>
  <section class="web-card stack">
    <div class="row wrap">
      <h3>固定题集 v{{ agent.checkRev || 0 }}</h3>
      <small
        >{{ currentSet.length }} 题 · 必过
        {{ currentSet.filter((c) => isRequired(c, team.requireTests)).length }} 题</small
      >
      <Btn class="secondary sm push" :why="pending" @click="show('checks', { id: agent.id })">管理题库</Btn>
    </div>
    <p v-if="!currentSet.length" class="info">在“管理题库”中添加测试问题，或生成候选题并人工确认。</p>
    <details v-else>
      <summary>核对题面、样例与预期</summary>
      <div v-for="(s, i) in currentSet" :key="s.id" class="entry">
        <strong>{{ i + 1 }}. {{ s.question }}</strong>
        <p class="hint" v-if="s.rule?.data">{{ s.rule.data }}</p>
        <p class="hint">{{ isRequired(s, team.requireTests) ? '必过' : '选做' }} · {{ expectation(s) }}</p>
      </div>
    </details>
    <div class="row wrap">
      <label class="field flexible"
        ><span>试跑对象</span>
        <select v-model="version">
          <option :value="null">草稿 r{{ agent.rev }}</option>
          <option v-for="r in [...agent.releases].reverse()" :key="r.v" :value="r.v">
            发布版 v{{ r.v }}{{ r.v === agent.live ? '（当前上线）' : '' }}
          </option>
        </select></label
      >
      <small>{{ model?.name || '模型已移除' }}</small>
      <Btn v-if="!busy" class="primary" :why="runWhy" @click="batch">批量安全试跑</Btn>
      <button v-else class="secondary" @click="stop">停止测试</button>
    </div>
    <QualityProgress v-if="busy" :agent="agent.id" />
    <p class="hint">
      按所选版本的提示词和团队公开技能独立答题。只用本机模型和当前脱敏样例，工具提交在模拟环境去重，不连接真实系统。
    </p>
    <div v-if="manage" class="stack small schedule">
      <div class="row wrap">
        <h3>上线后复测</h3>
        <select v-model.number="hours" aria-label="定期复测频率">
          <option :value="0">关闭</option>
          <option :value="1">每小时</option>
          <option :value="24">每天</option>
          <option :value="168">每周</option>
          <option :value="720">每 30 天</option>
        </select>
        <Btn class="secondary sm" :why="scheduleWhy" @click="schedule">保存复测设置</Btn>
      </div>
      <label v-if="hours" class="row"
        ><input
          type="checkbox"
          v-model="confirmed"
        />已核对当前脱敏题集，允许定期对上线版本进行本机试跑</label
      >
      <p class="hint" v-if="policy.nextTest">
        下次复测 {{ dateTime(policy.nextTest) }} · 新增错误或无法核验时站内提示负责人
      </p>
      <p v-if="policy.warning" class="info warn">{{ policy.warning }}</p>
    </div>
  </section>
  <section class="web-card stack">
    <div class="row wrap">
      <h3>历史报告与版本对比</h3>
      <small>{{ batches.length }} 次试跑</small> <button class="text-btn push" @click="load">刷新报告</button>
    </div>
    <p v-if="!batches.length" class="hint">
      先批量试跑。两个版本使用相同的题集、样例和评分规则后，可逐题比较。
    </p>
    <div v-else class="form-cols">
      <label class="field"
        ><span>基准报告</span
        ><select v-model="left">
          <option value="">不对比</option>
          <option v-for="b in batches" :key="b.id" :value="b.id">{{ label(b) }}</option>
        </select></label
      >
      <label class="field"
        ><span>查看报告</span
        ><select v-model="right">
          <option v-for="b in batches" :key="b.id" :value="b.id">{{ label(b) }}</option>
        </select></label
      >
    </div>
    <template v-if="selected">
      <div>
        <strong
          >{{ selected.results.filter((t) => t.passed).length }} /
          {{ selected.results.length }} 题通过</strong
        >
        <p class="hint">
          {{ selected.scheduled ? '定期复测' : '手动试跑' }} · {{ selected.id }} · {{ selected.model }} ·
          {{ selected.ruleVersion }}
        </p>
        <p class="hint">
          题集 {{ selected.suite.slice(0, 8) }} · 数据 {{ selected.data.slice(0, 8) }} · 规则
          {{ selected.rubric.slice(0, 8) }}
        </p>
      </div>
      <p v-if="selected.stale" class="info warn">
        {{ selected.changed?.join('、') }}已变化。历史结果保留，请重新试跑。
      </p>
      <p v-if="selected.alert" class="info warn">{{ selected.alert }}</p>
      <template v-if="comparison">
        <p v-if="comparison.differences.length" class="info warn">
          {{ comparison.differences.join('、') }}不同，仅展示各自结果，不判断优劣。
        </p>
        <p v-else class="info">
          相同评测条件 · 新增错误 {{ comparison.results.filter((r) => r.addedError).length }} 题 ·
          新增无法核验 {{ comparison.results.filter((r) => r.lostCoverage).length }} 题
        </p>
        <details v-for="pair in comparison.results" :key="pair.id" class="entry">
          <summary>
            {{ pair.right?.question || pair.left?.question }}
            <small>{{ status(pair.left) }} → {{ status(pair.right) }}</small>
            <strong class="danger-text" v-if="pair.addedError">新增错误</strong>
            <small v-if="pair.costChange !== undefined"
              >费用变化 {{ pair.costChange > 0 ? '+' : '' }}{{ pair.costChange }} 元</small
            >
          </summary>
          <div class="form-cols">
            <div v-for="(result, i) in [pair.left, pair.right]" :key="i">
              <h4>{{ i ? '查看报告' : '基准报告' }}</h4>
              <QualityResult v-if="result" :result="result" /><small v-else>无此题</small>
            </div>
          </div>
        </details>
      </template>
      <template v-else
        ><details v-for="r in selected.results" :key="r.id" class="entry">
          <summary>{{ status(r) }} · {{ r.question }}</summary>
          <QualityResult :result="r" /></details
      ></template>
    </template>
  </section>
</template>
<style scoped>
.entry,
.schedule {
  border-top: 1px solid var(--line);
  padding-top: 12px;
  overflow-wrap: anywhere;
}
.entry + .entry {
  margin-top: 4px;
}
summary {
  cursor: pointer;
  color: var(--purple);
  line-height: 1.8;
}
summary > * {
  margin-left: 6px;
}
summary + .form-cols {
  padding-top: 14px;
}
.flexible {
  flex: 1 1 200px;
}
.schedule select {
  width: auto;
  max-width: 100%;
}
</style>
