<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { CheckCircle2, CircleAlert, Clock3, RefreshCw } from '@lucide/vue'
import { deliveryLabels, eventLabels, terminalJob } from '@mira/domain/job-events'
import type { Delivery, JobEvent } from '@mira/contracts/jobs/events'
import { stageNames } from '@mira/domain/execution'
import { operationStates } from '@mira/domain/business'
import { jobLabel, type WorkSummary } from '@mira/domain/web'
import { timelineRows, eventNumber } from '../../timeline'
import { historyPage } from '../../job-stream'
import { requestJobs } from '../../api'
import { state } from '../../../../../composables/useSession'

const props = defineProps<{ job: WorkSummary | Omit<WorkSummary, 'title'>; head?: number }>()
const delivery = ref<Delivery>()
const checking = ref(false),
  now = ref(Date.now())
const entries = shallowRef<JobEvent[]>([])
const cleanupPending = computed(() => {
  const open = new Set<string>()
  for (const e of entries.value) {
    if (!e.run) continue
    if (e.type === 'cleanup') open.add(e.run)
    if (e.type === 'released') open.delete(e.run)
  }
  return open.size > 0
})
const limited = ref(false),
  error = ref(''),
  fetching = ref(false)
const pageSize = 8
const limit = ref(pageSize)
const rows = computed(() => timelineRows(entries.value))
const visibleRows = computed(() => rows.value.slice(0, limit.value))
const clock = new Intl.DateTimeFormat('zh-CN', {
  hour12: false,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})
const day = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' })
function showDay(index: number) {
  const previous = rows.value[index - 1]
  return !previous || new Date(rows.value[index].at).toDateString() !== new Date(previous.at).toDateString()
}
const failure = (e: JobEvent) =>
  ['error', 'rejected', 'cleanup'].includes(e.type) ||
  ['error', 'unknown', 'denied', 'uncertain'].includes(e.state || '')
function info(e: JobEvent) {
  if (e.type === 'text') return e.chars + ' 字符'
  if (e.type === 'modelResult' && e.tokens != null) return e.tokens + ' Token'
  if (!e.state || e.state === 'running' || e.type === 'released') return ''
  const names: Partial<Record<NonNullable<JobEvent['state']>, string>> = ['receipt', 'reconciled'].includes(
    e.type,
  )
    ? operationStates
    : stageNames
  return names[e.state] || ''
}
let ctl: AbortController | undefined
let timer: number,
  pending = false,
  mounted = true
const scope = state.value.team.id,
  user = state.value.me.id
const current = () => mounted && state.value?.me.id === user && state.value.team.id === scope
async function fetchEvents() {
  if (!current()) return
  if (fetching.value) {
    pending = true
    return
  }
  clearTimeout(timer)
  pending = false
  fetching.value = true
  const task = (ctl = new AbortController())
  const job = props.job.id
  let after = entries.value.at(-1)?.seq ?? 0
  try {
    for (let i = 0; i < 6; i++) {
      const page = await historyPage(scope, job, user, after, task.signal)
      if (task.signal.aborted || props.job.id !== job || !current()) return
      delivery.value = page.delivery
      now.value = Date.now()
      limited.value = page.oldest > 1
      entries.value = [
        ...(page.reset ? [] : entries.value.filter((e) => e.seq >= page.oldest)),
        ...page.events,
      ]
      after = page.next
      error.value = ''
      if (!page.more) break
    }
  } catch (e) {
    if (task.signal.aborted || !current()) return
    entries.value = []
    delivery.value = undefined
    error.value = (e as Error).message
  } finally {
    if (ctl === task) {
      fetching.value = false
      if (pending) void fetchEvents()
      else if (!terminalJob(props.job.status)) schedule()
      else if (delivery.value && ['waiting', 'sending', 'query'].includes(delivery.value.state))
        schedule(5000)
      else if (delivery.value?.state === 'manual' && now.value - delivery.value.updated < 30000)
        schedule(30100 - (now.value - delivery.value.updated))
      else if (cleanupPending.value) schedule(10000)
    }
  }
}
async function checkDelivery() {
  if (!current() || !delivery.value || checking.value) return
  checking.value = true
  const id = props.job.id
  try {
    await requestJobs({ team: scope, op: 'checkDelivery', id, receipt: delivery.value.id }, user)
    if (current() && id === props.job.id) await fetchEvents()
  } catch (e) {
    if (current() && id === props.job.id) error.value = (e as Error).message
  } finally {
    checking.value = false
  }
}
function schedule(delay = 1500) {
  clearTimeout(timer)
  timer = window.setTimeout(fetchEvents, delay)
}
function reset() {
  ctl?.abort()
  ctl = undefined
  pending = false
  limit.value = pageSize
  clearTimeout(timer)
  fetching.value = false
  entries.value = []
  delivery.value = undefined
  limited.value = false
  error.value = ''
}
watch(
  [() => props.job.id, current],
  () => {
    reset()
    void fetchEvents()
  },
  { immediate: true },
)
watch([() => props.head, () => props.job.updated], () => {
  if (!props.head || props.head > (entries.value.at(-1)?.seq ?? 0) || terminalJob(props.job.status))
    void fetchEvents()
})
onBeforeUnmount(() => {
  mounted = false
  reset()
})
</script>
<template>
  <section class="journey" aria-label="办理时间线">
    <div class="row wrap top">
      <strong>办理时间线</strong>
      <span class="subtle">第 {{ job.attempt }} 次提交 · {{ jobLabel[job.status] }}</span>
      <Btn
        class="ico push"
        tip="刷新办理时间线"
        :why="fetching ? '正在读取，加载完成后可刷新' : ''"
        @click="fetchEvents"
        ><RefreshCw :size="15"
      /></Btn>
    </div>
    <div class="row wrap" v-if="delivery && !error">
      <span class="hint"
        >任务结束提醒 · {{ deliveryLabels[delivery.state] }} · {{ delivery.tries }} 次请求</span
      >
      <Btn
        v-if="delivery.state === 'manual'"
        class="secondary sm"
        :why="
          checking
            ? '正在核对，请等待本次查询结束'
            : now - delivery.updated < 30000
              ? '请在上次核对 30 秒后再查'
              : ''
        "
        @click="checkDelivery"
        >核对通知回执</Btn
      >
    </div>
    <p v-if="error" class="hint" role="alert">{{ error }}</p>
    <ol v-else-if="rows.length">
      <li
        v-for="(e, i) in visibleRows"
        :key="e.id"
        :class="{ failed: failure(e), success: e.type === 'done', child: e.parent }"
      >
        <time :datetime="new Date(e.at).toISOString()" :title="new Date(e.at).toLocaleString()">
          {{ clock.format(e.at) }}
          <small v-if="showDay(i)">{{ day.format(e.at) }}</small>
        </time>
        <span class="mark">
          <CircleAlert v-if="failure(e)" /><CheckCircle2 v-else-if="e.type === 'done'" /><Clock3
            v-else-if="['scheduled', 'paused', 'input', 'approval'].includes(e.type)"
          /><i v-else />
        </span>
        <div class="content">
          <span>{{ e.parent ? '协作 · ' : '' }}{{ eventLabels[e.type] }}</span>
          <small v-if="info(e)">{{ info(e) }}</small>
          <code v-if="(e.type === 'run' || e.type === 'child') && e.run">{{ e.run }}</code>
          <small v-if="rows[i + 1] && rows[i + 1].attempt !== e.attempt">第 {{ e.attempt }} 次提交</small>
        </div>
        <span class="order" :title="'事件编号 ' + eventNumber(e)">#{{ eventNumber(e) }}</span>
      </li>
    </ol>
    <p v-else class="hint">{{ fetching ? '正在读取进度…' : '这项任务没有独立的事件记录。' }}</p>
    <div v-if="!error && rows.length > pageSize" class="row wrap">
      <Btn v-if="limit < rows.length" class="secondary sm" @click="limit += pageSize">
        查看更早的记录（剩余 {{ rows.length - limit }} 条）
      </Btn>
      <Btn v-if="limit > pageSize" class="text-btn sm" @click="limit = pageSize"
        >只看最近 {{ pageSize }} 条</Btn
      >
    </div>
    <small v-if="limited">仅显示保留期内的进度，当前状态已同步。</small>
  </section>
</template>
<style scoped>
.journey {
  min-width: 0;
  border-top: 1px solid var(--line);
  padding-top: 12px;
}
.top {
  gap: 10px;
  margin-bottom: 10px;
}
.top strong {
  font:
    650 15px/1.5 'PingFang SC',
    sans-serif;
  color: var(--ink);
}
ol {
  margin: 0;
  padding: 0;
  list-style: none;
}
li {
  display: grid;
  grid-template-columns: 62px 22px minmax(0, 1fr) auto;
  gap: 8px;
  color: var(--text);
  font-size: 13px;
  line-height: 22px;
}
time,
.order,
code {
  color: var(--soft);
  font:
    12px/22px ui-monospace,
    monospace;
}
time small {
  display: block;
  font-size: 11px;
  line-height: 14px;
  margin-bottom: 7px;
}
.order {
  max-width: 12ch;
  overflow-wrap: anywhere;
}
.content {
  padding-bottom: 13px;
  overflow-wrap: anywhere;
}
.content small {
  color: var(--text);
  margin-left: 8px;
  font-size: 12px;
}
code {
  display: block;
  overflow-wrap: anywhere;
}
.mark {
  position: relative;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding-top: 3px;
  color: var(--purple);
}
.mark svg {
  width: 16px;
  height: 16px;
}
.mark i {
  margin-top: 4px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 0 3px var(--lav);
}
li:not(:last-child) .mark:after {
  position: absolute;
  content: '';
  top: 21px;
  bottom: -1px;
  width: 1px;
  background: var(--line);
}
.child .content {
  padding-left: 10px;
  border-left: 2px solid var(--lav);
}
li:first-child .content,
.success .content {
  font-weight: 600;
  color: var(--ink);
}
.success .mark {
  color: var(--green);
}
.failed .mark,
.failed .content {
  color: var(--red);
}
@media (max-width: 500px) {
  li {
    gap: 4px;
    grid-template-columns: 58px 20px minmax(0, 1fr) auto;
  }
  .top {
    gap: 6px;
  }
  .content small {
    display: block;
    margin: 0;
  }
}
</style>
