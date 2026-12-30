<script setup lang="ts">
import { computed, inject, onMounted, ref, type ComputedRef } from 'vue'
import { ArrowRight, Bot, ChevronRight, Plus, RefreshCw, MessageSquareText, ListChecks } from '@lucide/vue'
import type { AgentPath, JobSummary } from '@mira/contracts/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { go } from '../../../../../router/navigation'
import { can, explain, principal } from '../../../../../utils/request/platform'
import { availableAgents } from '../../../agent/public'
import { collectPending, type Pending } from '../../../inbox/public'
import { activeJob, jobLabel, platformJobs, toolLabel } from '../../../tasks/public'

const { busy, error, run } = useOperation()
const currentSpaceName = inject<ComputedRef<string | undefined> | undefined>('currentSpaceName', undefined)
const agents = ref<AgentPath[]>([])
const tasks = ref<JobSummary[]>([])
const queue = ref<Pending[]>([])
const unavailable = ref<string[]>([])
const pending = computed(() =>
  tasks.value.filter((t) => !['succeeded', 'rejected', 'cancelled', 'failed'].includes(t.state)),
)
const visible = computed(() => (pending.value.length ? pending.value : tasks.value))
const byId = (job: JobSummary) =>
  agents.value.find((item) => item.basisId === job.basisId)?.title ?? job.agentId
const stamp = new Intl.DateTimeFormat('zh-CN', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

function load() {
  return run(async () => {
    tasks.value = []
    agents.value = []
    queue.value = []
    unavailable.value = []
    const [paths, jobs, waiting] = await Promise.all([
      can('agents.available') && (can('jobs.submit') || can('jobs.list'))
        ? availableAgents().catch((cause) => {
            error.value = explain(cause)
            return []
          })
        : [],
      can('jobs.list') ? platformJobs({ view: 'home' }) : [],
      collectPending(),
    ])
    agents.value = paths
    tasks.value = jobs
    queue.value = waiting.items
    unavailable.value = waiting.unavailable
  })
}
onMounted(load)
</script>

<template>
  <div class="p-page front">
    <header class="p-heading">
      <div>
        <h1>你好，{{ principal?.actor }}</h1>
        <p v-if="principal?.space">
          当前空间为 {{ currentSpaceName ?? principal.space }}，可在<span class="wide">左侧导航</span
          ><span class="narrow">左上角菜单</span>切换。
        </p>
        <p v-else>这里列出个人可以使用的助手和任务。</p>
      </div>
      <div class="p-row">
        <Btn
          v-if="can('governance.search') && can('governance.trace')"
          @click="go(principal?.space ? 'runs' : 'job-trace')"
          >按原单追溯</Btn
        >
        <Btn :why="busy && '正在更新，请稍候'" @click="load"><RefreshCw />刷新</Btn>
      </div>
    </header>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
    <section v-if="queue.length || unavailable.length" class="p-stack">
      <div class="p-between">
        <h2>
          我的待办 <span class="p-badge">{{ queue.length }}</span>
        </h2>
        <Btn @click="go('notices')">待办与通知<ArrowRight /></Btn>
      </div>
      <p v-if="unavailable.length" class="p-muted" role="status">
        {{ unavailable.join('、') }}暂未更新，请刷新重试。
      </p>
      <div v-if="queue.length" class="p-panel recent">
        <div v-for="item in queue.slice(0, 5)" :key="item.kind + item.id" class="item">
          <ListChecks />
          <div class="intro">
            <strong>{{ item.label }} · {{ item.id.slice(-10) }}</strong>
            <small v-if="item.expiresMs"
              >{{ item.expiresMs < Date.now() ? '已逾期' : '截至' }} {{ stamp.format(item.expiresMs) }}</small
            >
          </div>
          <span class="p-badge">{{ item.state }}</span>
          <Btn @click="go(item.path)">查看</Btn>
        </div>
      </div>
    </section>
    <section v-if="can('jobs.submit') && can('agents.available')" class="p-stack">
      <div class="p-between">
        <h2>开始新对话</h2>
        <Btn @click="go('agents')">全部助手<ArrowRight /></Btn>
      </div>
      <div v-if="agents.length" class="p-grid">
        <Btn
          text
          v-for="path in agents.slice(0, 3)"
          :key="path.basisId"
          class="p-panel launch"
          @click="go('chat/' + path.agentId + '/' + path.basisId)"
        >
          <span class="tile"><Bot /></span>
          <span class="intro"
            ><strong>{{ path.title }}</strong>
            <small>版本 {{ path.version }} · {{ path.targetKind === 'space' ? '空间' : '个人' }}授权</small>
            <span v-if="path.tools?.length">{{
              path.tools.map((t) => toolLabel(t.name) + ' · ' + t.serviceId + ' v' + t.version).join('、')
            }}</span>
            <span v-else>{{ path.fields.includes('knowledge') ? '支持知识引用' : '文字对话' }}</span>
          </span>
          <ChevronRight />
        </Btn>
      </div>
      <div v-else-if="!busy && !error" class="p-panel p-between quiet">
        <div>
          <h3>还没有可用助手</h3>
          <p class="p-muted">助手完成发布和授权后会出现在这里。</p>
        </div>
        <Btn v-if="can('agents.save') && principal?.space" type="primary" @click="go('agents/new')"
          ><Plus />创建助手</Btn
        >
      </div>
    </section>
    <section v-if="can('jobs.list')" class="p-stack">
      <div class="p-between">
        <h2>{{ pending.length ? '进行中的任务' : '最近的任务' }}</h2>
        <Btn @click="go('tasks')">任务中心<ArrowRight /></Btn>
      </div>
      <div v-if="visible.length" class="p-panel recent">
        <div v-for="task in visible.slice(0, 6)" :key="task.jobId" class="p-row item">
          <MessageSquareText v-if="activeJob(task.state)" /><ListChecks v-else />
          <div class="intro">
            <strong
              >{{ byId(task) }} · {{ task.tool ? toolLabel(task.tool) : '第 ' + task.round + ' 轮' }}</strong
            >
            <small>{{ stamp.format(task.updatedMs) }}</small>
          </div>
          <span class="p-badge">{{ jobLabel(task.state) }}</span>
          <Btn v-if="can('jobs.read')" @click="go('chat/job/' + task.jobId)">查看对话</Btn>
        </div>
      </div>
      <p v-else-if="!busy && !error" class="p-panel p-muted">
        暂无任务。发送第一条消息后，可在这里查看办理进度。
      </p>
    </section>
    <p v-if="!can('jobs.list') && (!can('agents.available') || !can('jobs.submit'))" class="p-panel p-muted">
      可用入口随当前身份和空间变化。请从导航选择已获授权的功能。
    </p>
  </div>
</template>

<style scoped>
.front {
  max-width: 1130px;
  gap: 32px;
}
.front h1 {
  letter-spacing: -0.03em;
}
:deep(.launch),
.item {
  display: flex;
  align-items: center;
  gap: 16px;
  text-align: left;
}
:deep(.launch) {
  white-space: normal;
  overflow-wrap: anywhere;
  min-height: 128px;
  background: white;
  color: inherit;
  transition: border-color 0.15s;
}
:deep(.launch:hover) {
  border-color: var(--purple);
}
.tile {
  display: grid;
  place-content: center;
  width: 46px;
  height: 46px;
  border-radius: 14px;
  background: #ede9ff;
  color: #5941cf;
}
.launch:nth-child(2) .tile {
  background: #def5ee;
  color: #087c5b;
}
.launch:nth-child(3) .tile {
  background: #e6f1ff;
  color: #3863aa;
}
.intro {
  display: grid;
  gap: 5px;
  min-width: 0;
  flex: 1;
}
.intro small,
.intro span,
.launch .lucide-chevron-right,
.item > svg {
  color: var(--soft);
  font-size: 13px;
}
.recent {
  padding-block: 2px;
}
.item {
  padding-block: 16px;
}
.item + .item {
  border-top: 1px solid var(--line);
}
.quiet {
  min-height: 132px;
}
.narrow {
  display: none;
}
@media (max-width: 840px) {
  .wide {
    display: none;
  }
  .narrow {
    display: inline;
  }
}
@media (max-width: 540px) {
  .item > svg {
    display: none;
  }
  .item {
    gap: 8px;
  }
}
</style>
