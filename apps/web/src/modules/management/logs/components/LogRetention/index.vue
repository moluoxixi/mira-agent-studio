<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Archive, RefreshCw, ShieldCheck } from '@lucide/vue'
import { requestLogs } from '../../api'
import { attempt, toast } from '../../../../../composables/useUi'
import { dateTime } from '../../../../../utils/time'
import { team } from '../../../../../composables/useSession'
import {
  logKinds,
  logLevels,
  logModes,
  logFailures,
  type LogBatch,
  type LogKind,
  type LogPreview,
  type LogSettings,
  type LogPolicy,
} from '@mira/domain/logs'
import Empty from '../../../../../components/Empty/index.vue'
const emit = defineEmits<{ history: [batch: string] }>()
const space = team.value.id
const data = ref<LogSettings>()
const policy = ref<LogPolicy>({ kind: 'run', level: 'info', days: 90, mode: 'archive', version: 0 })
const from = ref(''),
  to = ref(''),
  busy = ref(false)
const preview = ref<LogPreview>()
const retryOf = ref('')
const result = ref<LogBatch>()
const reason = computed(() => (busy.value ? '正在处理，完成后可继续' : ''))
const invalid = computed(
  () =>
    reason.value ||
    (!data.value
      ? '尚未载入策略，请刷新后重试'
      : !Number.isInteger(policy.value.days) || policy.value.days < 1 || policy.value.days > 3650
        ? '请填写 1 至 3650 之间的整天数'
        : from.value && to.value && from.value > to.value
          ? '开始日期应早于或等于结束日期'
          : ''),
)
function change(kind: LogKind) {
  const p = data.value?.policies.find((v) => v.kind === kind)
  if (p) policy.value = { ...p }
  preview.value = undefined
  retryOf.value = ''
  result.value = undefined
}
function selected(e: Event) {
  change((e.target as HTMLSelectElement).value as LogKind)
}
let revision = 0
watch(
  [policy, from, to],
  () => {
    revision++
    preview.value = undefined
    retryOf.value = ''
    result.value = undefined
  },
  { deep: true, flush: 'sync' },
)
async function load() {
  busy.value = true
  await attempt(async () => {
    data.value = await requestLogs<LogSettings>({ team: space, op: 'settings' })
    change(policy.value.kind)
  })
  busy.value = false
}
async function plan(batch?: LogBatch) {
  if (batch) {
    change(batch.kind)
    policy.value.mode = batch.mode
    retryOf.value = batch.id
  }
  if (invalid.value) return
  const requested = revision
  const request = { ...policy.value }
  const range = batch
    ? { from: batch.from, to: batch.to }
    : {
        from: from.value ? new Date(from.value + 'T00:00:00').getTime() : undefined,
        to: to.value ? new Date(to.value + 'T23:59:59.999').getTime() : undefined,
      }
  busy.value = true
  result.value = undefined
  preview.value = undefined
  const next = await attempt(() =>
    requestLogs<LogPreview>({ team: space, op: 'preview', policy: request, range }),
  )
  if (next && revision === requested) preview.value = next
  busy.value = false
}
async function apply() {
  if (!preview.value || invalid.value) return
  busy.value = true
  const previous = preview.value
  preview.value = undefined
  const batch = await attempt(() =>
    requestLogs<LogBatch>({ team: space, op: 'apply', ...previous, retryOf: retryOf.value || undefined }),
  )
  if (batch) {
    await load()
    result.value = batch
    if (!batch.failure) toast('策略已保存，处理 ' + batch.processed + ' 条')
  }
  busy.value = false
}
async function verify(b: LogBatch) {
  busy.value = true
  await attempt(async () => {
    const check = await requestLogs<Pick<LogBatch, 'failure' | 'actual'>>({
      op: 'verify',
      team: space,
      batch: b.id,
    })
    toast(
      check.failure ? logFailures[check.failure] : '校验通过，共 ' + check.actual + ' 条',
      !!check.failure,
    )
  })
  busy.value = false
}
onMounted(load)
</script>
<template>
  <section class="web-card">
    <div class="row wrap">
      <h3 class="grow">分类保留策略</h3>
      <Btn class="ico" @click="load" :why="reason" aria-label="刷新策略"><RefreshCw /></Btn>
    </div>
    <p class="hint">按团队和类别处理到期记录。账单独立保存，审批、回执和审计依据不直接清理。</p>
    <div class="settings">
      <label class="field"
        ><span>日志类别</span>
        <select :value="policy.kind" @change="selected">
          <option v-for="(label, k) in logKinds" :value="k">{{ label }}</option>
        </select>
      </label>
      <label class="field"
        ><span>采集级别</span>
        <select v-model="policy.level">
          <option v-for="(label, k) in logLevels" :value="k">{{ label }}</option>
        </select>
      </label>
      <label class="field"
        ><span>在线保留天数</span><input type="number" v-model.number="policy.days" min="1" max="3650"
      /></label>
      <label class="field"
        ><span>到期处理</span
        ><select v-model="policy.mode">
          <option v-for="(label, k) in logModes" :value="k">{{ label }}</option>
        </select></label
      >
      <label class="field"><span>本批开始日期（可选）</span><input type="date" v-model="from" /></label>
      <label class="field"><span>本批结束日期（可选）</span><input type="date" v-model="to" /></label>
    </div>
    <div class="row wrap">
      <Btn class="secondary" :why="invalid" @click="plan()">预览影响范围</Btn>
      <span class="hint">变更采集级别只影响后续事件，必要依据始终记录。</span>
    </div>
    <div class="notice" v-if="preview" role="status">
      <h4>{{ retryOf ? '重试失败批次' : '本次预览' }} · {{ logKinds[policy.kind] }}</h4>
      <p>{{ logModes[policy.mode] }}，共 {{ preview.count }} 条，另有 {{ preview.held }} 条受保护。</p>
      <p class="hint">
        范围从 {{ preview.range.from ? dateTime(preview.range.from) : '最早记录' }} 至
        {{
          dateTime(Math.min(preview.cutoff - policy.days * 86400000, preview.range.to ?? Infinity))
        }}，确认后同时保存策略。
      </p>
      <p v-if="policy.mode === 'delete'" class="danger-text">清理后未归档的普通日志无法找回。</p>
      <div class="row wrap">
        <Btn :class="policy.mode === 'delete' ? 'negative' : 'primary'" :why="invalid" @click="apply">
          {{
            preview.count ? (policy.mode === 'delete' ? '确认保存并清理' : '确认保存并归档') : '确认保存策略'
          }}
        </Btn>
        <button class="ghost" @click="preview = undefined">取消</button>
      </div>
    </div>
    <div v-if="result" class="notice" role="status">
      <h4 :class="result.failure ? 'danger-text' : 'success'">
        {{ result.failure ? logFailures[result.failure] + '，已保留在线副本' : '处理完成' }}
      </h4>
      <p>
        预期 {{ result.expected }} 条，{{ result.mode === 'delete' ? '已清理' : '归档校验' }}
        {{ result.mode === 'delete' ? result.processed : result.actual }} 条，受保护 {{ result.held }} 条。
      </p>
    </div>
  </section>
  <div class="row wrap section-title">
    <h3><Archive :size="17" /> 处理批次</h3>
    <span class="hint">最近 100 批</span>
  </div>
  <section class="web-list" v-if="data?.batches.length">
    <article class="entry row wrap" v-for="b in data.batches" :key="b.id">
      <div class="grow">
        <h4>{{ logKinds[b.kind] }} · {{ logModes[b.mode] }} · {{ b.processed }} 条</h4>
        <p class="hint">{{ dateTime(b.at) }} · {{ b.id }} · {{ b.actor }}</p>
        <p class="hint">范围从 {{ b.from ? dateTime(b.from) : '最早记录' }} 至 {{ dateTime(b.to) }}</p>
        <p class="hint" v-if="b.retryOf">重试自 {{ b.retryOf }}</p>
        <p v-if="b.failure" class="danger-text">
          {{ logFailures[b.failure] }} · 预期 {{ b.expected }} 条，实际 {{ b.actual }} 条。在线记录已保留。
        </p>
        <details v-if="!b.failure && b.mode !== 'delete'">
          <summary>查看校验摘要</summary>
          <p class="hint">SHA-256 · {{ b.hash }}</p>
        </details>
      </div>
      <Btn v-if="b.failure" class="secondary sm" :why="reason" @click="plan(b)">重新预览</Btn>
      <template v-else-if="b.mode !== 'delete' && b.processed">
        <Btn class="secondary sm" :why="reason" @click="verify(b)"><ShieldCheck />复核</Btn>
        <button class="text-btn" @click="emit('history', b.id)">回查归档</button>
      </template>
    </article>
  </section>
  <Empty v-else-if="!busy" title="暂无处理批次" detail="预览并执行后，可在这里复核和回查。" />
</template>
<style scoped>
.settings {
  margin: 20px 0;
  display: grid;
  gap: 16px;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.settings input,
.settings select {
  max-width: 100%;
  height: 42px;
}
.notice {
  margin-top: 18px;
  padding: 16px;
  border-radius: 10px;
  background: var(--muted);
  display: grid;
  gap: 9px;
}
.section-title {
  margin: 24px 0 14px;
}
.section-title h3 {
  display: flex;
  align-items: center;
  gap: 7px;
}
.entry {
  overflow-wrap: anywhere;
}
details {
  margin-top: 6px;
  font-size: 12px;
  color: var(--soft);
}
summary {
  cursor: pointer;
}
@media (max-width: 980px) {
  .settings {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 570px) {
  .settings {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }
}
</style>
