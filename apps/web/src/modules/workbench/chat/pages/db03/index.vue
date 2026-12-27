<script setup lang="ts">
import { bindingKey } from '@mira/contracts/tool-binding'
import { Chat } from '@ai-sdk/vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowUp, BookOpen, Bot, Check, Files, ListChecks, Plus, RefreshCw, Search, X } from '@lucide/vue'
import type { AgentPath, JobSummary } from '@mira/contracts/platform'
import type { JobDetail } from '@mira/contracts/jobs/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { ui } from '../../../../../composables/useUi'
import { current, go } from '../../../../../router/navigation'
import { can, explain, PlatformError, requestId } from '../../../../../utils/request/platform'
import { availableAgents, choiceTag, fieldLabels, payerLabel, resolveRoute } from '../../../agent/public'
import {
  activeJob,
  scheduleReason,
  jobLabel,
  platformJobs,
  readJob,
  toolLabel,
  uploadJobFile,
  type Submission,
} from '../../../tasks/public'
import { JobActions } from '../../../tasks/ui'
import { resolveCitation, useCitationSearch } from '../../../../resources/knowledge/public'
import { jobTransport } from '../../transport'

type Citation = Awaited<ReturnType<typeof resolveCitation>>
const [, target, basis, citation] = current.value.split('/')
const jobId = target === 'job' ? basis : undefined
const { busy, error, run } = useOperation()
const controller = new AbortController()
const { signal } = controller
const job = ref<JobDetail>()
const previous = ref<JobSummary[]>([])
const choices = ref<AgentPath[]>([])
const selected = ref('')
const recipient = ref('')
const input = ref('')
const tool = ref('')
const supplement = ref(false)
const schedule = ref('')
const documents = ref<{ fileId: string; name: string }[]>([])
const library = ref(false)
const question = ref('')
const citations = ref<Citation[]>([])
const results = ref<Citation[]>([])
const state = ref('')
const receiving = ref(false)
const uncertain = ref(false)
const routeChanged = ref(false)
let declined: AgentPath | undefined
const path = computed(() => choices.value.find((row) => row.basisId === selected.value))
const fields = computed(() => path.value?.fields ?? [])
const canDeliver = computed(
  () =>
    !jobId &&
    path.value?.targetKind === 'space' &&
    fields.value.includes('deliver') &&
    can('jobs.deliver') &&
    can('jobs.read'),
)
watch(
  [selected, canDeliver],
  () => {
    recipient.value = ''
  },
  { flush: 'sync' },
)
const searchBasis = computed(() =>
  fields.value.includes('knowledge') && can('knowledge.search') && can('knowledge.citation')
    ? (job.value?.basisId ?? path.value?.basisId)
    : undefined,
)
const retrieval = useCitationSearch(signal, () => searchBasis.value)
const pendingSearch = retrieval.pending
const noMatches = ref(false)
watch(searchBasis, async (id) => {
  question.value = ''
  results.value = []
  noMatches.value = false
  pendingSearch.value = ''
  library.value = false
  if (!id) return
  try {
    if (await retrieval.restore()) library.value = true
  } catch (cause) {
    if (!signal.aborted && searchBasis.value === id) error.value = explain(cause)
  }
})
const canAsk = computed(
  () =>
    can('jobs.submit') &&
    (!jobId || ['succeeded', 'failed', 'rejected', 'cancelled'].includes(job.value?.state ?? '')),
)
const tools = computed(() =>
  (path.value?.tools ?? []).filter(({ policy }) => {
    if (!can('enterprise.receipt')) return false
    if (policy.intent)
      return (
        can('enterprise.write') &&
        can('enterprise.confirm') &&
        (policy.action !== 'stock.cancel' || can('enterprise.cancel'))
      )
    return can('enterprise.read')
  }),
)
const dirty = computed(
  () =>
    !!(
      input.value ||
      recipient.value ||
      tool.value ||
      schedule.value ||
      supplement.value ||
      documents.value.length ||
      citations.value.length
    ),
)
watch(dirty, (value) => {
  ui.dirty = value
})
const reason = computed(() => {
  if (busy.value || receiving.value) return '正在处理，请稍候'
  if (uncertain.value) return '上次提交尚未确认，请先按原编号核对'
  if (!jobId && (!path.value || routeChanged.value)) return '请先选择助手并核对授权条件'
  if (!jobId && documents.value.length && !fields.value.includes('files'))
    return '所选授权不含附件，请移除附件后发送'
  if (!jobId && tool.value && !tools.value.some((b) => bindingKey(b) === tool.value))
    return '所选授权不含这项办理方式，请重新选择'
  if (recipient.value && (!canDeliver.value || !/^[\w-]{1,96}$/.test(recipient.value)))
    return '请核对收件人编号或清空收件人'
  if (recipient.value && (documents.value.length || citations.value.length || tool.value || supplement.value))
    return '指定收件人仅用于独立问答，请移除附件、引用和业务操作，取消补充，或清空收件人'
  if (!input.value.trim()) return '输入本轮问题后即可发送'
  return scheduleReason(schedule.value, Date.now(), true) || false
})
let pending: Submission | undefined
function submission(text: string): Submission {
  if (pending) return pending
  const route = job.value
    ? { sessionId: job.value.sessionId, expectedRound: job.value.round }
    : {
        agentId: path.value!.agentId,
        basisId: selected.value,
        selection: path.value!,
        ...(recipient.value ? { recipient: recipient.value } : {}),
      }
  pending = {
    ...route,
    submissionId: requestId(),
    text,
    ...(schedule.value ? { due: Date.parse(schedule.value) } : {}),
    ...(tool.value
      ? { tool: tools.value.find((b) => bindingKey(b) === tool.value)! }
      : supplement.value
        ? { needsInput: true }
        : {}),
    ...(documents.value.length ? { fileIds: documents.value.map((item) => item.fileId) } : {}),
    ...(citations.value.length ? { citationIds: citations.value.map((item) => item.citationId) } : {}),
  }
  return pending
}
const chat = new Chat({
  transport: jobTransport({
    current: () => job.value,
    input: submission,
    accepted: (next) => {
      pending = undefined
      if (signal.aborted) return
      ui.dirty = false
      go('chat/job/' + next.jobId, true)
    },
    progress: (value) => {
      state.value = value
    },
    complete: (value) => {
      job.value = value
      state.value = value.state
    },
  }),
  onError: (cause) => {
    if (signal.aborted) return
    if (
      pending &&
      'selection' in pending &&
      cause instanceof PlatformError &&
      ['NO_ROUTE', 'ROUTE_REQUIRED', 'ROUTE_CHANGED'].includes(cause.code)
    ) {
      declined = pending.selection
      pending = undefined
      uncertain.value = false
      routeChanged.value = true
      selected.value = ''
      choices.value = []
      results.value = []
      citations.value = []
      library.value = false
      chat.messages = []
      return
    }
    if (
      pending &&
      cause instanceof PlatformError &&
      [400, 401, 403, 404, 409, 422, 429].includes(cause.status) &&
      !['BAD_RESPONSE', 'DELIVERY_UNKNOWN', 'STALE_SCOPE'].includes(cause.code)
    )
      pending = undefined
    uncertain.value = !!pending
    if (cause instanceof PlatformError && [401, 403, 404].includes(cause.status)) clearVisible()
    chat.messages = []
    error.value = explain(cause)
  },
})
const partial = computed(
  () =>
    chat.messages
      .filter((m) => m.role === 'assistant')
      .at(-1)
      ?.parts.filter((part) => part.type === 'text')
      .at(-1)?.text,
)
function clearVisible() {
  job.value = undefined
  previous.value = []
  choices.value = []
  selected.value = ''
  results.value = []
  citations.value = []
  library.value = false
  chat.messages = []
}
function returnToDraft() {
  if (!window.confirm('上次提交可能已受理。返回编辑后再次发送会新建任务。已核对任务中心，仍要返回吗？'))
    return
  uncertain.value = false
  pending = undefined
  error.value = ''
}
async function stream() {
  if (receiving.value || !job.value || !activeJob(job.value.state) || !can('jobs.events')) return
  receiving.value = true
  error.value = ''
  chat.clearError()
  chat.messages = []
  try {
    await chat.resumeStream()
  } catch (cause) {
    chat.messages = []
    if (cause instanceof PlatformError && [401, 403, 404].includes(cause.status)) clearVisible()
    if (!signal.aborted) error.value = explain(cause)
  } finally {
    receiving.value = false
  }
}
async function load() {
  if (jobId) {
    job.value = await readJob(jobId, signal)
    state.value = job.value.state
    selected.value = job.value.basisId
    if (can('jobs.list'))
      previous.value = (await platformJobs())
        .filter((item) => item.sessionId === job.value?.sessionId)
        .sort((a, b) => a.round - b.round)
  }
  if (can('agents.available') && can('jobs.submit')) choices.value = await availableAgents()
  if (!jobId && target) {
    const match = choices.value.find((item) => item.agentId === target && item.basisId === basis)
    if (!match) throw Error('助手版本或授权已不可用，请回到 Agent 中心重新选择')
    const automatic = citation?.startsWith('auto-')
    if (automatic) {
      const offer = await resolveRoute(target)
      if (signal.aborted) return
      if (offer.basisId !== basis || choiceTag(offer) !== citation)
        throw Error('试点或默认版本已变化，请回到 Agent 中心重新选择')
      choices.value = choices.value.map((item) => (item.basisId === basis ? offer : item))
    }
    selected.value = match.basisId
    if (citation && !automatic) {
      if (!fields.value.includes('knowledge') || !can('knowledge.citation'))
        throw Error('此助手不能使用该知识引用')
      citations.value = [await resolveCitation(citation, signal, match.basisId)]
    }
  } else if (!jobId && choices.value.length === 1) selected.value = choices.value[0].basisId
}
onMounted(async () => {
  await run(load)
  if (!signal.aborted && !error.value) void stream()
})
watch(
  () => job.value,
  (item, _, cleanup) => {
    if (item?.state !== 'scheduled' || !item.due) return
    let timer: ReturnType<typeof setTimeout>
    const wake = () => {
      const remaining = item.due! - Date.now()
      if (remaining <= 0) void reload()
      else timer = setTimeout(wake, Math.min(remaining + 100, 86400000))
    }
    timer = setTimeout(wake, Math.max(250, Math.min(item.due - Date.now() + 100, 86400000)))
    cleanup(() => clearTimeout(timer))
  },
)
onBeforeUnmount(() => {
  controller.abort()
  chat.dispose()
})

function send(recheck = false) {
  if (recheck ? !pending : !!reason.value) return
  const passed = !recheck && scheduleReason(schedule.value, Date.now(), true)
  if (passed) {
    error.value = passed
    return
  }
  return run(async () => {
    chat.messages = []
    chat.clearError()
    await chat.sendMessage({ text: recheck ? pending!.text : input.value.trim() })
    if (routeChanged.value && !signal.aborted) await reloadChoices()
  })
}
async function reloadChoices() {
  const items = await availableAgents()
  if (!signal.aborted) choices.value = items.filter((row) => row.agentId === declined?.agentId)
}
function terms(row: AgentPath) {
  const target = row.targetKind === 'space' ? '空间' : '个人'
  const payer = payerLabel(row)
  const scope = row.fields.map((field) => fieldLabels[field]).join('、')
  const operations = row.tools?.length
    ? '（' +
      row.tools.map((t) => toolLabel(t.name) + ' · ' + t.serviceId + ' v' + t.version).join('、') +
      '）'
    : ''
  const choice =
    row.choice?.kind === 'pilot'
      ? '试点至 ' + new Date(row.choice.expiresMs).toLocaleString('zh-CN') + ' · '
      : row.choice?.kind === 'default'
        ? '默认版 · '
        : ''
  return `${choice}${target} ${row.target} · ${payer} · ${scope}${operations} · 有效至 ${new Date(row.expiresMs).toLocaleString('zh-CN')}`
}
function difference(row: AgentPath) {
  if (!declined || declined.basisId !== row.basisId) return '另一项可用授权'
  const changed = []
  if (declined.version !== row.version) changed.push('版本')
  if (declined.payer !== row.payer || declined.sponsorSpace !== row.sponsorSpace) changed.push('费用承担方')
  if (declined.sponsorship !== row.sponsorship) changed.push('代付状态')
  if (declined.fields.includes('deliver') !== row.fields.includes('deliver')) changed.push('指定收件范围')
  if (declined.target !== row.target || declined.targetKind !== row.targetKind) changed.push('接收方')
  if (declined.expiresMs !== row.expiresMs) changed.push('有效期')
  if (
    declined.fields.filter((f) => f !== 'deliver').join() !==
      row.fields.filter((f) => f !== 'deliver').join() ||
    JSON.stringify(declined.tools) !== JSON.stringify(row.tools)
  )
    changed.push('可用范围')
  return (changed.join('、') || '授权修订') + '已变化'
}
function acceptSelection(id: string) {
  if (busy.value || !routeChanged.value || !choices.value.some((row) => row.basisId === id)) return
  selected.value = id
  routeChanged.value = false
  declined = undefined
  error.value = ''
}
function choose(event: Event) {
  const control = event.target as HTMLSelectElement
  const row = choices.value.find((item) => item.basisId === control.value)
  if (row) go('chat/' + row.agentId + '/' + row.basisId)
  control.value = selected.value
}
function addFile(event: Event) {
  const node = event.target as HTMLInputElement
  const file = node.files?.[0]
  node.value = ''
  if (!file || documents.value.length >= 4) return
  return run(async () => {
    documents.value.push({ fileId: await uploadJobFile(file), name: file.name })
  })
}
function find() {
  return run(async () => {
    const query = question.value.trim()
    if (!pendingSearch.value && !query) return
    if (!searchBasis.value) throw Error('请先选择已授权检索和引用知识的助手')
    results.value = []
    noMatches.value = false
    const hits = pendingSearch.value ? await retrieval.lookup() : await retrieval.start(query)
    if (question.value.trim() === query) {
      results.value = hits
      noMatches.value = !hits.length
    }
  })
}
async function reload() {
  if (!jobId || (job.value && ui.dirty)) return
  await run(async () => {
    clearVisible()
    await load()
  })
  if (!error.value) void stream()
}
</script>

<template>
  <div class="p-page conversation">
    <header class="p-heading">
      <div>
        <h1>{{ path?.title ?? job?.agentId ?? '新对话' }}</h1>
        <p v-if="job">版本 {{ job.version }} · 第 {{ job.round }} 轮 · {{ jobLabel(state) }}</p>
        <p v-else-if="path">版本 {{ path.version }} · {{ terms(path) }}</p>
      </div>
      <div v-if="job" class="p-row">
        <Btn class="secondary" @click="go('tasks/' + job.jobId)"><ListChecks />查看进度</Btn>
        <Btn v-if="can('jobs.submit')" class="secondary" @click="go('chat')"><Plus />新对话</Btn>
      </div>
    </header>
    <nav v-if="previous.length > 1" class="p-tabs" aria-label="会话历史">
      <button
        v-for="item of previous"
        :key="item.jobId"
        :aria-pressed="item.jobId === jobId"
        @click="go('chat/job/' + item.jobId)"
      >
        第 {{ item.round }} 轮
      </button>
    </nav>
    <template v-if="job">
      <p class="bubble question">{{ job.text }}</p>
      <div v-if="job.answer || partial || receiving" class="p-stack reply" aria-live="polite">
        <strong class="p-row"><Bot />{{ path?.title ?? job.agentId }}</strong>
        <p class="bubble">
          {{
            (!receiving ? job.answer?.text : (partial ?? job.answer?.text)) ||
            (state === 'queued' ? '等待执行节点接单…' : '正在整理回答…')
          }}
        </p>
      </div>
      <JobActions :job="job" @changed="reload" />
      <div v-if="!receiving && !job.answer" class="p-row">
        <Btn
          class="secondary"
          :why="busy ? '正在加载，请稍候' : ui.dirty && '请先保存或清空草稿'"
          @click="reload"
        >
          <RefreshCw />{{ activeJob(job.state) ? '重新连接' : '刷新状态' }}
        </Btn>
      </div>
    </template>
    <Btn v-else-if="jobId && error" class="secondary" :why="busy && '正在读取原任务，请稍候'" @click="reload">
      <RefreshCw />重新读取原任务
    </Btn>
    <template v-else-if="!jobId && !routeChanged">
      <div class="welcome">
        <span class="mark"><Bot :size="36" /></span>
        <h2>你想让助手做什么？</h2>
        <label v-if="choices.length" class="p-field"
          >选择助手
          <select :value="selected" @change="choose">
            <option value="">请选择版本</option>
            <option v-for="item in choices" :key="item.basisId" :value="item.basisId">
              {{ item.title }} · 版本 {{ item.version }} · {{ item.target }} · {{ payerLabel(item) }} ·
              {{ item.basisId.slice(0, 6) }}
            </option>
          </select>
        </label>
        <p v-else-if="!busy && !error" class="p-muted">当前没有可用助手，请先获得使用授权。</p>
      </div>
    </template>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
    <section v-if="routeChanged" class="p-panel p-stack" role="status">
      <h2>使用条件已变化，请重新核对</h2>
      <p>尚未创建任务。问题和附件已保留，知识引用需要重新选择。</p>
      <p class="bubble question">{{ input }}</p>
      <article v-for="row in choices" :key="row.basisId" class="p-panel p-stack">
        <strong>{{ row.title }} · 版本 {{ row.version }} · {{ difference(row) }}</strong>
        <p>{{ terms(row) }}</p>
        <div>
          <Btn class="primary" :why="busy && '正在核对，请稍候'" @click="acceptSelection(row.basisId)"
            >按此条件继续编辑</Btn
          >
        </div>
      </article>
      <p v-if="!choices.length && !busy && !error">当前助手没有可用授权，请联系管理员确认。</p>
      <div>
        <Btn class="secondary" :why="busy && '正在核对，请稍候'" @click="run(reloadChoices)"
          ><RefreshCw />重新读取授权</Btn
        >
      </div>
    </section>
    <section v-else-if="uncertain" class="p-panel p-stack">
      <h2>尚未确认本次提交</h2>
      <p>按原编号核对会保留相同的内容，不会重复创建任务。也可前往任务中心查看。</p>
      <div class="p-row">
        <Btn class="primary" :why="busy && '正在核对，请稍候'" @click="send(true)">按原编号核对</Btn>
        <Btn v-if="can('jobs.list')" class="secondary" @click="go('tasks')">任务中心</Btn>
        <Btn class="secondary" :why="busy && '正在核对，请稍候'" @click="returnToDraft">返回编辑</Btn>
      </div>
    </section>
    <p v-else-if="job && previous.some((item) => item.round > job!.round)" class="p-panel p-muted">
      请选择最新一轮继续提问。
    </p>
    <section v-else-if="canAsk && (job || path)" class="p-stack p-panel composer">
      <p v-if="!job && documents.length && !fields.includes('files')" class="p-error">
        当前授权不含附件。请移除附件后再发送。
      </p>
      <div v-if="!job && tool && !tools.some((b) => bindingKey(b) === tool)" class="p-row">
        <span>当前授权不含原办理方式。</span>
        <Btn class="secondary" @click="tool = ''">改为普通对话</Btn>
      </div>
      <div v-if="tools.length" class="p-row">
        <label class="p-field"
          >办理方式<select v-model="tool" @change="supplement = false">
            <option value="">普通对话</option>
            <option v-for="item in tools" :key="bindingKey(item)" :value="bindingKey(item)">
              {{ toolLabel(item.name) }} · {{ item.serviceId }} v{{ item.version }}
            </option>
          </select></label
        >
        <p v-if="tool" class="p-muted">提交后填写业务信息。涉及写入时还需要明确确认。</p>
      </div>
      <details>
        <summary>{{ schedule ? '预约时间 · ' + schedule.replace('T', ' ') : '预约执行' }}</summary>
        <div class="p-row">
          <label class="p-field">执行时间（本地）<input type="datetime-local" v-model="schedule" /></label>
          <Btn v-if="schedule" class="secondary" @click="schedule = ''">清除预约</Btn>
        </div>
        <p class="p-muted">可选未来 365 天内的时间。到期后开始排队，涉及业务办理仍需本人确认。</p>
      </details>
      <div v-if="library" class="p-stack library">
        <div v-if="pendingSearch" class="p-stack" role="status">
          <p>上次检索待核对。核对只读取原记录，不重复计费。</p>
          <code>{{ pendingSearch }}</code>
          <div>
            <Btn class="secondary" :why="busy && '请等待当前操作完成后再核对'" @click="find">按原号核对</Btn>
          </div>
        </div>
        <div v-else class="p-row">
          <input
            v-model="question"
            type="search"
            maxlength="5000"
            autocomplete="off"
            placeholder="查找当前空间的知识"
            aria-label="知识检索"
            @input="
              () => {
                results = []
                noMatches = false
              }
            "
            @keydown.enter.prevent="find"
          />
          <Btn
            class="secondary"
            :why="busy ? '正在检索，请稍候' : !question.trim() && '请输入检索内容'"
            @click="find"
            ><Search />检索</Btn
          >
        </div>
        <p v-if="noMatches" role="status">未找到匹配的内容，请尝试更具体的关键词。</p>
        <div v-for="hit in results" :key="hit.citationId" class="p-stack">
          <strong>{{ hit.title }}</strong>
          <p>{{ hit.text }}</p>
          <div>
            <Btn
              class="secondary"
              :why="
                citations.some((c) => c.citationId === hit.citationId)
                  ? '已引用，移除后可再次添加'
                  : citations.length >= 12 && '最多引用 12 条，请先移除一条'
              "
              @click="citations.push(hit)"
              ><Check />引用片段</Btn
            >
          </div>
        </div>
      </div>
      <div v-if="citations.length || documents.length" class="p-row">
        <Btn
          v-for="(item, i) in citations"
          :key="item.citationId"
          class="secondary"
          :aria-label="'移除引用 ' + item.title"
          @click="citations.splice(i, 1)"
          ><BookOpen />{{ item.title }}<X
        /></Btn>
        <Btn
          v-for="(item, i) in documents"
          :key="item.fileId"
          class="secondary"
          :aria-label="'移除附件 ' + item.name"
          @click="documents.splice(i, 1)"
          ><Files />{{ item.name }}<X
        /></Btn>
      </div>
      <div v-if="canDeliver" class="p-stack">
        <label class="p-field"
          >指定收件人（选填）
          <input
            v-model.trim="recipient"
            maxlength="96"
            autocomplete="off"
            placeholder="当前空间的成员编号"
          />
        </label>
        <p class="p-muted">仅交付本次独立问答的最终答复。请勿输入私人内容，收件人可在任务中心查看。</p>
      </div>
      <textarea
        v-model="input"
        aria-label="本轮问题"
        rows="4"
        maxlength="32000"
        :placeholder="job ? '继续本轮会话…' : '输入问题或描述办理需求…'"
        @keydown.ctrl.enter.prevent="send()"
        @keydown.meta.enter.prevent="send()"
      />
      <div class="p-between">
        <div class="p-row">
          <template v-if="fields.includes('files') && can('jobs.upload')">
            <input ref="upload" type="file" hidden @change="addFile" />
            <Btn
              class="secondary"
              :why="
                busy ? '正在处理附件，请稍候' : documents.length >= 4 && '每轮最多 4 份附件，请先移除一份'
              "
              @click="($refs.upload as HTMLInputElement).click()"
              ><Files />附件</Btn
            >
          </template>
          <Btn v-if="searchBasis" class="secondary" :aria-expanded="library" @click="library = !library"
            ><BookOpen />引用知识</Btn
          >
          <label v-if="!tool && can('jobs.supply')" class="p-row"
            ><input v-model="supplement" type="checkbox" />等我补充再执行</label
          >
        </div>
        <Btn
          class="primary"
          :why="reason"
          :aria-label="schedule ? '预约发送' : '发送'"
          tip="Ctrl 或 ⌘ + Enter 发送"
          @click="send()"
          >{{ schedule ? '预约发送' : '发送' }}<ArrowUp
        /></Btn>
      </div>
    </section>
  </div>
</template>

<style scoped>
.conversation {
  max-width: 860px;
  min-height: min(100%, 700px);
}
.welcome {
  display: grid;
  justify-items: center;
  gap: 18px;
  margin-block: auto;
  padding: 5vh 0;
}
.welcome label {
  width: min(100%, 380px);
}
.mark {
  display: grid;
  place-items: center;
  width: 68px;
  height: 68px;
  border-radius: 24px;
  background: #ede9ff;
  color: var(--accent);
}
.bubble {
  white-space: pre-wrap;
  line-height: 1.8;
}
.question {
  align-self: flex-end;
  background: var(--lav);
  border-radius: 16px 16px 4px 16px;
  padding: 13px 17px;
  max-width: 84%;
}
.reply strong {
  color: var(--accent);
}
.composer {
  box-shadow: 0 8px 34px #3024680c;
  border-radius: 19px;
  margin-top: auto;
}
.composer:focus-within {
  border-color: #a298eb;
}
.composer textarea {
  border-color: transparent;
  padding: 4px;
  min-height: 85px;
  resize: vertical;
}
.composer label {
  font-size: 13px;
}
.library {
  padding: 12px 0;
  max-height: 300px;
  overflow: auto;
  border-bottom: 1px solid var(--line);
}
.library input {
  width: auto;
  flex: 1;
  min-width: 140px;
}
.library code {
  overflow-wrap: anywhere;
}
</style>
