<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { ArrowUp, RefreshCw, Plus } from '@lucide/vue'
import { requestBusiness, conversationPaths } from '../../api'
import { useEnterprise } from '../../../../../utils/request/session'
import { go } from '../../../../../router/navigation'
import { state } from '../../../../../composables/useSession'
import Empty from '../../../../../components/Empty/index.vue'
type Agent = { agentId: string; agentVersion: number; name: string; useKnowledge: boolean }
type Job = Agent & { jobId: string; state: string; sessionId: string; text: string; round: number }
const call = useEnterprise(),
  agents = ref<Agent[]>([]),
  jobs = ref<Job[]>([]),
  chosen = ref(''),
  conversation = ref(''),
  draft = ref(''),
  busy = ref(false),
  error = ref('')
type ToolTask = { jobId?: string; agentId?: string; state: string; handoverPending?: boolean }
const linked = ref<Record<string, ToolTask>>({})
const answers = ref<Record<string, string>>({})
const current = computed(() =>
  jobs.value.filter((j) => j.sessionId === conversation.value).sort((a, b) => a.round - b.round),
)
const agent = computed(() => agents.value.find((a) => a.agentId === chosen.value))
const status: Record<string, string> = {
  queued: '等待执行',
  approval: '等待执行审批',
  running: '执行中',
  paused: '等待继续',
  done: '已完成',
  cancelled: '已取消',
  error: '执行失败',
  rejected: '执行审批已驳回',
  finalizing: '正在保存进度',
}
const toolStatus: Record<string, string> = {
  draft: '等待你核对并确认操作',
  waiting: '等待业务授权',
  ready: '已授权，请到任务中心继续',
  expired: '授权已过期，请重新确认',
  unknown: '请到任务中心核对原单',
  finished: '工具调用已完成，业务进度以回执为准',
  cancelled: '操作已取消',
  failed: '工具调用未完成',
  sending: '正在核对',
}
function detail(t: ToolTask) {
  return t.handoverPending
    ? '已授权，等待各 Agent 保存进度并释放环境'
    : toolStatus[t.state] || '请查看任务进度'
}
const ongoing = computed(() =>
  current.value.some((t) => !['done', 'error', 'rejected', 'cancelled'].includes(t.state)),
)
const wait = computed(() => (busy.value ? '正在读取最新对话，请等待完成' : ''))
const why = computed(
  () =>
    wait.value ||
    (!state.value.authorization?.actions.includes('platform.run')
      ? '请联系管理员开通 Agent 执行权限'
      : ongoing.value
        ? '上一轮仍在处理中，请刷新并在本轮结束后发送'
        : !agent.value
          ? '请先选择已发布的 Agent'
          : !draft.value.trim()
            ? '请输入消息内容'
            : ''),
)
function openConversation(job: Job) {
  conversation.value = job.sessionId
  chosen.value = job.agentId
  void load()
}
async function load() {
  busy.value = true
  error.value = ''
  try {
    const tasks = await requestBusiness<{ items: ToolTask[] }>({ op: 'list' })
    linked.value = Object.fromEntries(tasks.items.filter((t) => t.jobId).map((t) => [t.jobId!, t]))
    const [a, j] = await Promise.all([
      call<{ items: Agent[] }>(conversationPaths.agents),
      call<{ items: Job[] }>(conversationPaths.list),
    ])
    agents.value = a.items
    jobs.value = j.items
    chosen.value = chosen.value || a.items[0]?.agentId || ''
    answers.value = {}
    for (const t of current.value.filter((t) => t.state === 'done' && !linked.value[t.jobId])) {
      try {
        answers.value[t.jobId] = (
          await call<{ text: string }>(conversationPaths.answer, { jobId: t.jobId })
        ).text
      } catch {
        answers.value[t.jobId] = '暂时无法核实回答的可见范围。'
      }
    }
  } catch {
    jobs.value = []
    error.value = '无法读取当前空间的对话，请核对企业授权和运行环境。'
  } finally {
    busy.value = false
  }
}
let pending: { key: string; id: string } | undefined
async function send() {
  if (why.value || !agent.value) return
  busy.value = true
  try {
    const last = current.value.at(-1)
    const body = {
      text: draft.value.trim(),
      ...(last
        ? { sessionId: last.sessionId, expectedRound: last.round }
        : { agentId: agent.value.agentId, agentVersion: agent.value.agentVersion }),
    }
    const key = JSON.stringify(body)
    if (pending?.key !== key) pending = { key, id: crypto.randomUUID() }
    const job = await call<Job>(conversationPaths.submit, { ...body, submissionId: pending.id })
    conversation.value = job.sessionId
    draft.value = ''
    pending = undefined
    await load()
  } catch {
    error.value = '没有确认消息提交结果，请刷新对话查看任务进度。'
  } finally {
    busy.value = false
  }
}
onMounted(load)
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>对话工作台</h1>
      <p>使用 Agent 已绑定的运行环境。</p>
    </div>
    <Btn :why="wait" class="secondary" @click="load"><RefreshCw />刷新</Btn>
  </header>
  <p v-if="error" role="alert" class="info warn">{{ error }}</p>
  <Empty
    v-if="!busy && !agents.length && !jobs.length"
    title="暂无可用 Agent"
    detail="请联系管理员为当前空间发布已绑定运行环境的 Agent。"
  >
    <button class="secondary" @click="go('home')">前往工作首页</button></Empty
  >
  <section v-else class="thread">
    <aside>
      <button class="secondary" @click="conversation = ''"><Plus />新对话</button>
      <button
        v-for="t in jobs.filter(
          (row, index) => jobs.findIndex((item) => item.sessionId === row.sessionId) === index,
        )"
        :key="t.jobId"
        @click="openConversation(t)"
        :class="{ purple: conversation === t.sessionId }"
      >
        <span class="ellipsis">{{ t.text }}</span>
      </button>
    </aside>
    <div class="stack">
      <label v-if="!conversation" class="field"
        ><span>Agent</span
        ><select v-model="chosen">
          <option v-for="a in agents" :key="a.agentId" :value="a.agentId">{{ a.name }}</option>
        </select></label
      >
      <div class="web-card stack" v-for="j in current" :key="j.jobId">
        <strong>{{ j.text }}</strong><template v-if="linked[j.jobId]"
          ><p>Agent {{ linked[j.jobId].agentId }} · {{ detail(linked[j.jobId]) }}</p>
          <button class="text-btn" @click="go('tasks/' + j.jobId)">查看关联任务</button></template
        >
        <p v-else>{{ answers[j.jobId] || status[j.state] || '请刷新任务进度' }}</p>
      </div>
      <form class="stack" @submit.prevent="send">
        <textarea v-model="draft" maxlength="5000" aria-label="消息" placeholder="输入消息" rows="4" />
        <div class="row wrap">
          <button type="button" class="text-btn" @click="go('home')">打开仓储业务</button
          ><Btn class="primary push" type="submit" :why="why">发送<ArrowUp /></Btn>
        </div>
      </form>
    </div>
  </section>
</template>
<style scoped>
.thread {
  display: grid;
  grid-template-columns: minmax(120px, 220px) minmax(0, 1fr);
  gap: 24px;
}
aside {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
aside button {
  justify-content: start;
  padding: 10px;
}
.web-card {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
@media (max-width: 680px) {
  .thread {
    grid-template-columns: 1fr;
  }
  aside {
    max-height: 180px;
    overflow: auto;
  }
}
</style>
