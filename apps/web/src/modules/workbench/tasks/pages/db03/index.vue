<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ArrowLeft, ArrowRight, MessagesSquare, RefreshCw } from '@lucide/vue'
import type { JobSummary } from '@mira/contracts/platform'
import type { JobDetail, Progress } from '@mira/contracts/jobs/platform'
import { current, go } from '../../../../../router/navigation'
import { can, explain, PlatformError, requestId } from '../../../../../utils/request/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { ui } from '../../../../../composables/useUi'
import { jobCommand, platformJobs, progressPage, readJob, reviewSteps, watchJob } from '../../client'
import { activeJob, cancelableRead, jobLabel, toolLabel } from '../../status'
import { yuan } from '../../../../management/usage/public'
import JobActions from '../../components/JobActions/index.vue'
import ReceivedAnswers from '../../components/ReceivedAnswers/index.vue'
import DeliveryEditor from '../../components/DeliveryEditor/index.vue'

const id = current.value.split('/')[1]
const tasks = ref<JobSummary[]>([])
const detail = ref<JobDetail>()
const history = ref<Progress[]>([])
const reviews = ref<Awaited<ReturnType<typeof reviewSteps>>>()
const reset = ref(false)
const more = ref(false)
const filter = ref('全部')
const query = ref('')
const inboxRevision = ref(0)
const { error, busy, run, success } = useOperation()
const cancellations = new Map<string, { revision: number; requestId: string }>()
const canCancelRead = (job: JobSummary) =>
  !id && can('jobs.list') && can('jobs.cancel') && cancelableRead(job)

function cancelRead(job: JobSummary) {
  if (busy.value || !canCancelRead(job)) return
  const row = tasks.value.find((item) => item.jobId === job.jobId)
  if (!row || row.revision !== job.revision || !canCancelRead(row)) return
  if (!window.confirm(`确认取消 ${row.agentId} 尚未发送的只读查询（${row.jobId}）？已发生的费用仍会记录。`))
    return
  const prior = cancellations.get(row.jobId)
  const key = prior?.revision === row.revision ? prior.requestId : requestId()
  cancellations.set(row.jobId, { revision: row.revision, requestId: key })
  return run(async () => {
    const updated = await jobCommand(row, 'cancel', key)
    cancellations.delete(row.jobId)
    tasks.value = tasks.value.map((item) =>
      item.jobId === row.jobId && item.revision === row.revision ? updated : item,
    )
  }, '已取消未发送的只读查询。')
}

const formatTime = (time: number) => new Date(time).toLocaleString('zh-CN', { hour12: false })
const category = (state: string) => {
  if (activeJob(state)) return '执行中'
  if (['succeeded', 'failed', 'cancelled', 'rejected'].includes(state)) return '已结束'
  return '待跟进'
}
const matches = computed(() =>
  tasks.value.filter(
    (t) =>
      (filter.value === '全部' || filter.value === category(t.state)) &&
      [t.agentId, t.jobId, t.sessionId, t.tool && toolLabel(t.tool)].some((s) =>
        s?.includes(query.value.trim()),
      ),
  ),
)

let cursor = 0
async function loadEvents() {
  const page = await progressPage(id, history.value.at(-1)?.seq ?? 0)
  cursor = page.lastSeq
  if (page.reset) {
    history.value = []
    reset.value = true
    more.value = false
    return
  }
  history.value.push(...page.items)
  more.value = (history.value.at(-1)?.seq ?? 0) < page.lastSeq
}
function load() {
  return run(async () => {
    tasks.value = []
    detail.value = undefined
    history.value = []
    reviews.value = undefined
    reset.value = false
    more.value = false
    if (!id) {
      inboxRevision.value++
      if (can('jobs.list')) tasks.value = await platformJobs()
      for (const [jobId, pending] of cancellations) {
        if (
          !tasks.value.some(
            (row) => row.jobId === jobId && row.revision === pending.revision && canCancelRead(row),
          )
        )
          cancellations.delete(jobId)
      }
      return
    }
    if (!can('jobs.read')) throw Error('当前身份无法读取任务详情')
    if (can('jobs.events')) await loadEvents()
    if (can('agents.collab.read')) reviews.value = await reviewSteps(id)
    detail.value = await readJob(id)
  })
}
// The detail page follows state changes only. Read the authoritative job before exposing new actions.
watch([detail, busy, () => ui.dirty], async ([job, reading, editing], _, cleanup) => {
  if (!job || reading || editing || !activeJob(job.state) || !can('jobs.events')) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  const { signal } = controller
  try {
    for await (const frame of watchJob(id, cursor, signal)) {
      if (signal.aborted || ui.dirty || busy.value) return
      if (frame.name === 'answer') continue
      await load()
      return
    }
    if (signal.aborted) return
    // A connection may close without a final frame when access is withdrawn.
    const page = await progressPage(id, cursor, signal)
    if (signal.aborted || ui.dirty || busy.value) return
    if (page.reset || page.lastSeq > cursor || page.terminal) await load()
    else error.value = '进度连接中断，请刷新原任务。'
  } catch (cause) {
    if (signal.aborted) return
    if (cause instanceof PlatformError && cause.status < 500) {
      detail.value = undefined
      reviews.value = undefined
      history.value = []
    }
    error.value = explain(cause)
  }
})
onMounted(load)
</script>

<template>
  <div class="p-page">
    <div class="p-heading">
      <div>
        <h1>{{ id ? '任务详情' : '任务中心' }}</h1>
        <p>{{ id ? '每轮任务保留原始提交和处理进度。' : '查看当前授权范围内最近的任务。' }}</p>
      </div>
      <div class="p-row">
        <Btn v-if="id && can('jobs.list')" class="secondary" @click="go('tasks')"><ArrowLeft />返回列表</Btn>
        <Btn
          class="secondary"
          :why="busy ? '正在读取，请稍候' : ui.dirty && '请先提交或清空输入，有待核对的交付请先核对结果'"
          @click="load"
          ><RefreshCw />刷新</Btn
        >
      </div>
    </div>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
    <p v-if="success" role="status" class="p-success">{{ success }}</p>
    <ReceivedAnswers v-if="!id && inboxRevision > 0 && can('jobs.receive')" :key="inboxRevision" />
    <template v-if="detail">
      <section class="p-panel p-stack">
        <div class="p-between">
          <h2>{{ detail.agentId }} · 版本 {{ detail.version }} · 第 {{ detail.round }} 轮</h2>
          <span class="p-badge">{{ jobLabel(detail.state) }}</span>
        </div>
        <p class="text">{{ detail.text }}</p>
        <p v-if="detail.answer" class="text result">{{ detail.answer.text }}</p>
        <JobActions :job="detail" @changed="load" />
        <div class="p-actions">
          <Btn class="primary" @click="go('chat/job/' + id)"><MessagesSquare />在对话中打开</Btn>
        </div>
        <details>
          <summary>核对编号</summary>
          <dl>
            <dt>任务</dt>
            <dd>{{ id }}</dd>
            <dt>会话</dt>
            <dd>{{ detail.sessionId }}</dd>
            <dt>本次执行</dt>
            <dd>{{ detail.attemptId }}</dd>
            <dt>使用授权</dt>
            <dd>{{ detail.basisId }}</dd>
            <template v-if="detail.callId"
              ><dt>工具调用</dt>
              <dd>{{ detail.callId }}</dd></template
            >
            <template v-if="detail.operationId"
              ><dt>企业原单</dt>
              <dd>{{ detail.operationId }}</dd></template
            >
          </dl>
        </details>
      </section>
      <DeliveryEditor
        v-if="can('jobs.deliver') && detail.round === 1 && detail.channel === 'chat'"
        :job-id="detail.jobId"
      />
      <div class="p-grid">
        <section v-if="can('jobs.events')" class="p-panel p-stack">
          <h2>处理进度</h2>
          <p v-if="reset" class="p-muted">早期事件已超出保留期，详情显示最新状态。</p>
          <ol>
            <li v-for="item in history" :key="item.seq">
              <strong>{{ jobLabel(item.type) }}</strong>
              <small>{{ formatTime(item.occurredMs) }} · {{ item.attemptId.slice(0, 8) }}</small>
            </li>
          </ol>
          <Btn v-if="more" class="secondary" :why="busy && '正在加载，请稍候'" @click="run(loadEvents)"
            >继续加载</Btn
          >
        </section>
        <section v-if="reviews?.items.length" class="p-panel p-stack">
          <h2>协作记录</h2>
          <p>
            主助手 · {{ reviews.parent.released ? '无运行中实例' : '尚未释放' }} · ¥{{
              yuan(reviews.parent.amountE8)
            }}
          </p>
          <div v-for="step in reviews.items" :key="step.step" class="p-stack">
            <strong>{{ step.agentId }} · 版本 {{ step.version }}</strong>
            <p>
              {{
                step.result ??
                (step.state === 'waiting'
                  ? '等待原事项续办'
                  : step.state === 'aborted'
                    ? '已中止'
                    : jobLabel(step.state))
              }}
            </p>
            <span class="p-muted"
              >{{ step.released ? '实例已释放' : '尚未释放' }} · 费用 ¥{{ yuan(step.amountE8) }}</span
            >
          </div>
        </section>
      </div>
    </template>
    <section v-if="!id && (can('jobs.list') || can('jobs.read'))" class="p-panel p-stack">
      <div class="p-between">
        <nav class="p-tabs" aria-label="筛选状态">
          <button
            v-for="name in ['全部', '待跟进', '执行中', '已结束']"
            :key="name"
            :aria-pressed="name === filter"
            @click="filter = name"
          >
            {{ name }}
          </button>
        </nav>
        <input v-model="query" type="search" aria-label="搜索任务" placeholder="助手、编号或工具" />
      </div>
      <div v-if="matches.length" class="p-table">
        <table>
          <thead>
            <tr>
              <th>助手与任务</th>
              <th>轮次</th>
              <th>状态</th>
              <th>更新时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="task in matches" :key="task.jobId">
              <td>
                <strong>{{ task.agentId }} · {{ task.tool ? toolLabel(task.tool) : '对话' }}</strong
                ><small>{{ task.jobId }}</small>
              </td>
              <td>{{ task.round }}</td>
              <td>
                <span class="p-badge">{{ jobLabel(task.state) }}</span>
              </td>
              <td>{{ formatTime(task.updatedMs) }}</td>
              <td>
                <Btn v-if="can('jobs.read')" class="secondary" @click="go('tasks/' + task.jobId)"
                  >详情<ArrowRight
                /></Btn>
                <Btn
                  v-if="canCancelRead(task)"
                  class="secondary"
                  :aria-label="'取消查询 · ' + task.agentId + ' · ' + task.jobId"
                  :why="busy && '正在核对任务，请在完成后重试'"
                  @click="cancelRead(task)"
                  >取消查询</Btn
                >
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else-if="!busy && !error" class="p-muted">
        {{ can('jobs.list') ? '没有符合条件的任务。' : '当前身份只可按已知编号查看任务。' }}
      </p>
    </section>
  </div>
</template>

<style scoped>
input[type='search'] {
  max-width: 260px;
}
.text {
  white-space: pre-wrap;
  line-height: 1.8;
}
.result {
  background: #f6f7fb;
  padding: 16px;
  border-radius: 10px;
}
small {
  display: block;
  color: var(--soft);
  margin-top: 4px;
}
ol {
  margin: 0;
  padding-left: 24px;
}
li {
  padding: 8px;
}
li::marker {
  color: var(--accent);
}
dl {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 10px;
}
dd {
  margin: 0;
}
</style>
