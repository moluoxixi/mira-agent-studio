<script setup lang="ts">
import { NInput, NTable } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useLatest } from '../../../../../composables/useLatest.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { current, go } from '../../../../../router/navigation.ts'
import { can, PlatformError, principal } from '../../../../../utils/request/platform.ts'
import { moment, pendingReason, useSubmission } from '../../../governance/public.ts'
import { availableAgentTitles } from '../../../../workbench/agent/public.ts'
import { jobHistory, listJobs, readJob } from '../../client.ts'
import { searchTrace, taskTrace, exportTrace, summaryText } from '../../trace.ts'
import TaskTrace from '../../components/TaskTrace/index.vue'

const { run, busy, error } = useOperation()
const jobs = ref<Awaited<ReturnType<typeof listJobs>>>([])
const titles = ref(new Map<string, string>())
const detailHeading = ref<HTMLElement>()
let returnFocus = ''
const pageTitle = computed(() => (current.value.split('/')[0] === 'job-trace' ? '任务追溯' : '运行记录'))
const job = ref<Awaited<ReturnType<typeof readJob>>>()
const history = ref<Awaited<ReturnType<typeof jobHistory>>>()
const trace = ref<Awaited<ReturnType<typeof taskTrace>>>()
const matches = ref<Awaited<ReturnType<typeof searchTrace>>>()
const kind = ref('job')
const query = ref('')
const submit = useSubmission()
const choices = [
  { key: 'job', label: '任务编号' },
  { key: 'operation', label: '企业原单号', right: 'enterprise.receipt' },
  { key: 'grant', label: '授权编号' },
  { key: 'submission', label: '受理号' },
  { key: 'basis', label: '使用依据' },
  { key: 'attempt', label: '处理尝试编号' },
  { key: 'call', label: '企业调用号', right: 'enterprise.receipt' },
  { key: 'trace', label: '追踪编号', right: 'governance.inspect' },
]
const kinds = computed(() => choices.filter((item) => !item.right || can(item.right)))
const searchReason = computed(
  () =>
    (busy.value && pendingReason) ||
    (!query.value.trim() && '请填写要追溯的完整编号。') ||
    (!/^[\w-]{1,96}$/.test(query.value.trim()) && '请使用完整编号，编号仅含字母、数字、连字符或下划线。'),
)
const latest = useLatest(() => current.value)
function closeDetails() {
  latest.cancel()
  job.value = undefined
  history.value = undefined
  trace.value = undefined
}
watch(
  [query, kind],
  () => {
    matches.value = undefined
    closeDetails()
  },
  { flush: 'sync' },
)
async function search(more = false) {
  const option = choices.find((item) => item.key === kind.value)
  closeDetails()
  const previous = more ? matches.value : undefined
  matches.value = undefined
  if (
    !option ||
    !can('governance.search') ||
    (option.right && !can(option.right)) ||
    !/^[\w-]{1,96}$/.test(query.value.trim())
  )
    return
  const latestSearch = latest.begin()
  const result = await searchTrace(kind.value, query.value.trim(), previous?.items.at(-1)?.jobId)
  if (latestSearch()) matches.value = { ...result, items: [...(previous?.items ?? []), ...result.items] }
}
const states: Record<string, string> = {
  scheduled: '已预约',
  queued: '排队中',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  unknown: '结果待核实',
  waiting: '等待处理',
  needs_input: '待补充资料',
  confirm: '待确认',
  ready: '已就绪',
  interaction_required: '待授权',
  enterprise_pending: '等待企业回执',
  receipt: '已收到回执',
  rejected: '已拒绝',
}
const filter = ref('')
const visible = computed(() => jobs.value.filter((item) => !filter.value || item.state === filter.value))
const last = computed(() => history.value?.items.at(-1)?.seq ?? 0)
const duration = computed(() => {
  const events = history.value
  const first = events?.items[0]
  const end = events?.items.at(-1)
  if (
    !events?.terminal ||
    events.reset ||
    first?.seq !== 1 ||
    !end ||
    end.seq !== events.lastSeq ||
    end.type !== job.value?.state ||
    end.attemptId !== job.value.attemptId ||
    end.occurredMs < first.occurredMs
  )
    return
  const ms = end.occurredMs - first.occurredMs
  return ms < 1000 ? ms + ' 毫秒' : (ms / 1000).toLocaleString('zh-CN') + ' 秒'
})
async function collapse() {
  closeDetails()
  await nextTick()
  if (returnFocus) document.getElementById(returnFocus)?.focus()
}
function openDetails(id: string, origin: string) {
  returnFocus = origin
  void run(() => inspect(id))
}
async function inspect(id: string) {
  closeDetails()
  if (!can('jobs.read')) return
  const latestRecord = latest.begin()
  const [record, summary, events] = await Promise.all([
    readJob(id),
    can('governance.trace') ? taskTrace(id) : undefined,
    can('jobs.events') ? jobHistory(id) : undefined,
  ])
  if (!latestRecord()) return
  if (
    summary &&
    (summary.jobId !== record.jobId ||
      summary.agentId !== record.agentId ||
      summary.version !== record.version ||
      summary.basisId !== record.basisId ||
      summary.attemptId !== record.attemptId ||
      summary.state !== record.state)
  )
    throw new PlatformError(409, 'REVISION_CONFLICT')
  job.value = record
  trace.value = summary
  history.value = events
  await nextTick()
  if (latestRecord()) detailHeading.value?.focus()
}
async function next() {
  if (!job.value || !history.value) return
  const latestEvents = latest.begin()
  const result = await jobHistory(job.value.jobId, last.value)
  if (!latestEvents()) return
  if (!result.reset) result.items = [...history.value.items, ...result.items]
  history.value = result
}
async function refresh() {
  const id = job.value?.jobId ?? current.value.split('/')[1]
  closeDetails()
  matches.value = undefined
  const latestRefresh = latest.begin()
  jobs.value = []
  titles.value.clear()
  if (can('jobs.list')) {
    const owner = principal.value
    const items = await listJobs()
    if (!latestRefresh() || owner !== principal.value || !can('jobs.list')) return
    jobs.value = items
    const names = await availableAgentTitles(items)
    if (!latestRefresh() || owner !== principal.value || !can('jobs.list')) return
    titles.value = names
  }
  if (!latestRefresh()) return
  if (query.value.trim()) await search()
  else if (id && can('jobs.read')) await inspect(id)
}
async function download() {
  if (!trace.value || !can('governance.export')) return
  const latestExport = latest.begin()
  const owner = principal.value
  const receipt = await submit(exportTrace, { jobId: trace.value.jobId })
  if (!latestExport() || principal.value !== owner || !can('governance.export')) return
  const url = URL.createObjectURL(new Blob([summaryText(receipt)], { type: 'text/plain;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = '任务追溯-' + receipt.exportId + '.txt'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
onMounted(() => run(refresh))
</script>

<template>
  <div class="p-page" :aria-busy="busy">
    <div class="p-heading">
      <div>
        <h1>{{ pageTitle }}</h1>
        <p>{{ principal?.space ? '当前空间' : '个人空间' }}里由我发起、仍有权查看的任务。</p>
      </div>
      <Btn :why="busy && pendingReason" @click="run(refresh)">刷新记录</Btn>
    </div>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <section v-if="can('governance.search')" class="p-panel p-stack">
      <h2>按原单追溯</h2>
      <form class="p-row" @submit.prevent="!searchReason && run(() => search())">
        <label
          >查找方式
          <BaseSelect
            v-model:value="kind"
            :options="kinds.map((item) => ({ value: item.key, label: item.label }))"
          />
        </label>
        <label class="identifier"
          >完整编号
          <NInput
            v-model:value="query"
            maxlength="96"
            placeholder="输入或粘贴编号"
            :input-props="{ autocomplete: 'off' }"
          />
        </label>
        <Btn type="primary" attr-type="submit" :why="searchReason">查找任务</Btn>
      </form>
      <template v-if="matches">
        <p v-if="!matches.items.length" class="p-muted" role="status">
          未找到当前范围中你可以查看的任务。请核对查找方式和完整编号。
        </p>
        <div v-for="item in matches.items" :key="item.jobId" class="p-between match">
          <div>
            <strong
              >{{ item.agentId }} · 版本 {{ item.version }} · {{ states[item.state] ?? '状态待核实' }}</strong
            >
            <p class="p-muted">{{ moment(item.updatedMs) }} · {{ item.jobId }}</p>
          </div>
          <Btn
            :id="'trace-' + item.jobId"
            :why="busy && pendingReason"
            @click="openDetails(item.jobId, 'trace-' + item.jobId)"
            >查看追溯</Btn
          >
        </div>
        <Btn v-if="matches.more" :why="busy && pendingReason" @click="run(() => search(true))"
          >更多匹配任务</Btn
        >
      </template>
    </section>
    <section v-if="job" class="p-panel p-stack">
      <div class="p-between">
        <h2 ref="detailHeading" tabindex="-1">
          {{ titles.get(job.basisId) ?? job.agentId }} · {{ states[job.state] }}
        </h2>
        <Btn :why="busy && pendingReason" @click="collapse">收起</Btn>
      </div>
      <p class="p-muted">
        版本 {{ job.version }} · 第 {{ job.round }} 轮 · {{ moment(job.updatedMs) }} 更新<span
          v-if="duration"
        >
          · 总耗时 {{ duration }}</span
        >
      </p>
      <div class="p-grid">
        <div>
          <h3>问题</h3>
          <p class="original">{{ job.text }}</p>
        </div>
        <div>
          <h3>最终答案</h3>
          <p class="original">{{ job.answer?.text ?? '尚无最终答案。' }}</p>
        </div>
      </div>
      <div v-if="job.answer" class="p-actions">
        <Btn v-if="can('quality.list')" :why="busy && pendingReason" @click="go('quality/' + job.jobId)"
          >评价答案</Btn
        >
        <Btn
          v-if="can('verification.batches')"
          type="primary"
          :why="busy && pendingReason"
          @click="go('verification/' + job.jobId)"
          >核验明细</Btn
        >
      </div>
      <details>
        <summary>任务编号与处理记录</summary>
        <p class="p-muted">助手 {{ job.agentId }} · 任务 {{ job.jobId }}</p>
        <TaskTrace v-if="trace" :trace="trace" :busy="busy" @download="run(download)" />
      </details>
      <p v-if="history?.reset" class="p-muted">早期事件已归档，当前显示最新任务状态。</p>
      <ol v-else-if="history?.items.length">
        <li v-for="event in history.items" :key="event.seq">
          <span>{{ event.seq }}</span> {{ states[event.type] ?? event.type }}
          <time>{{ moment(event.occurredMs) }}</time>
        </li>
      </ol>
      <Btn
        v-if="history && !history.reset && history.lastSeq > last"
        :why="busy && pendingReason"
        @click="run(next)"
        >更多事件</Btn
      >
    </section>
    <section v-if="can('jobs.list')" class="p-panel p-stack">
      <div class="p-between">
        <h2>最近任务</h2>
        <label class="p-row"
          >状态
          <BaseSelect
            v-model:value="filter"
            :options="[
              { value: '', label: '全部' },
              ...Array.from(new Set(jobs.map((item) => item.state))).map((state) => ({
                value: state,
                label: states[state],
              })),
            ]"
          />
        </label>
      </div>
      <div v-if="visible.length" class="p-table">
        <NTable>
          <thead>
            <tr>
              <th>助手</th>
              <th>状态与详情</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in visible" :key="item.jobId">
              <td>
                <Btn
                  v-if="can('jobs.read')"
                  :id="'title-' + item.jobId"
                  class="job-name"
                  text
                  type="primary"
                  :why="busy && pendingReason"
                  @click="openDetails(item.jobId, 'title-' + item.jobId)"
                  >{{ titles.get(item.basisId) ?? item.agentId }}</Btn
                >
                <strong v-else>{{ titles.get(item.basisId) ?? item.agentId }}</strong>
                <p class="p-muted">版本 {{ item.version }} · 第 {{ item.round }} 轮</p>
                <time>{{ moment(item.updatedMs) }}</time>
              </td>
              <td>
                <div class="p-between">
                  <span class="p-badge">{{ states[item.state] }}</span>
                  <Btn
                    v-if="can('jobs.read')"
                    :id="'view-' + item.jobId"
                    :aria-label="
                      '查看详情 · ' +
                      (titles.get(item.basisId) ?? item.agentId) +
                      ' · ' +
                      moment(item.updatedMs)
                    "
                    :why="busy && pendingReason"
                    @click="openDetails(item.jobId, 'view-' + item.jobId)"
                    >查看详情</Btn
                  >
                </div>
              </td>
            </tr>
          </tbody>
        </NTable>
      </div>
      <p v-else-if="!busy" class="p-muted">当前没有匹配的任务。完成一次工作台提问后可在这里查看记录。</p>
    </section>
  </div>
</template>

<style scoped>
summary {
  color: var(--accent);
  cursor: pointer;
  margin-bottom: 8px;
}
h2[tabindex] {
  scroll-margin-top: 96px;
}
.p-table td:last-child {
  width: 230px;
}
.job-name {
  max-width: 100%;
  height: auto;
  white-space: normal;
  text-align: left;
}
.job-name :deep(.n-button__content) {
  white-space: normal;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
@media (max-width: 640px) {
  .p-table td:last-child {
    width: 130px;
  }
}
form {
  align-items: flex-end;
  flex-wrap: wrap;
}
form label {
  display: grid;
  gap: 6px;
}
.identifier {
  flex: 1;
  min-width: min(100%, 240px);
}
.match {
  border-top: 1px solid var(--line);
  padding-top: 12px;
  overflow-wrap: anywhere;
}
.original {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 260px;
  overflow: auto;
  margin-top: 10px;
}
ol {
  padding: 0;
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 12px 20px;
  list-style: none;
}
li {
  display: grid;
  align-items: center;
  grid-template-columns: auto auto;
  gap: 3px 8px;
}
li span {
  grid-row: span 2;
  border: 1px solid var(--line);
  padding: 5px 9px;
  border-radius: 50%;
  font-size: 13px;
}
time {
  font-size: 12px;
  color: var(--soft);
}
</style>
